import { escape, isSceneBreak, markdown, pastedBreak } from './markdown.ts'

// Scripts are plain text in the Fountain format, so they open in other
// screenwriting apps. A blank line separates the parts of a scene.
export type Element = 'slug' | 'cue' | 'paren' | 'speech' | 'shift'
export interface Row { kind: Element | 'action' | 'blank', text: string, line: number }

const place = /^(?:INT|EXT|EST|INT\.?\/EXT|EXT\.?\/INT|I\/E)[. ]/i
const shift = /^(?:FADE (?:IN|OUT|TO BLACK)|CUT TO BLACK|[\p{Lu}\p{N} '’/-]+ TO)[:.]?$/u
export const isSlug = (line: string) => place.test(line) || /^\.[^.\s]/.test(line)

export const numberWords = 'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|' +
  'sixteen|seventeen|eighteen|nineteen|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[- ](?:one|two|three|four|five|six|seven|eight|nine))?'
// Plays have numbered acts and scenes in place of INT. and EXT. Words that
// also name everyday things, such as the German Aufzug, are left out.
const act = 'act|acte|acto|ato|atto|akt|dějství|действие|акт|дія', scene = 'scene|scène|szene|escena|cena|scena|scéna|сцена|явление|ява'
const apart = 'prologue|prolog|proloog|prólogo|prologo|пролог|epilogue|épilogue|epilog|epiloog|epílogo|epilogo|эпилог|епілог|' +
  'interlude|intermède|interludio|interlúdio|interludium|intermezzo|zwischenspiel|mezihra|интермедия|інтермедія'
const count = `\\s+(?:\\d{1,2}[a-z]?|x{0,3}(?:ix|iv|v?i{0,3})(?<=[ivx])|${numberWords})`
const numbered = `(?:${act})${count}(?:,?\\s+(?:${scene})${count})?|(?:${scene})${count}|(?:${apart})${count}`
// A description needs a full stop, colon or dash before it, or brackets. ACT 2
// (O.S.) is someone who speaks.
const about = '(?:[.:]\\s+|\\s+-\\s+|[.:]?\\s*[–—]\\s*)(\\S.{0,79})', brackets = "\\((?!(?:v\\.? ?o|o\\.? ?[sc])\\b|cont(?:['’]d|\\.))[^()]{1,80}\\)", note = '(?:\\s*(?:\\[\\[.*\\]\\]|/\\*.*\\*/))?'
const stage = new RegExp(`^(?:(?:${numbered})\\s+${brackets}|(?:${numbered}|${apart})(?:${about}|\\s*[.:–—-]?))${note}$`, 'iu')
// "Act one. Then wait." is a sentence. A heading says Act One or ACT ONE.
const sentence = new RegExp(`^\\p{L}+\\s+(?:${numberWords})(?:[.:]\\s|\\s*[–—-]\\s*|\\s+\\()\\S`, 'u')
// So is "Act 3 - the one they cut - is lost.", or a line that quotes someone.
const goesOn = /^(?:\p{Ll}|["“„«'‘].*["”“»'’],?\s+\p{Ll})/u
export function isStageHeading(line: string) {
  const found = stage.exec(line)
  return !!found && !sentence.test(line) && !(/^\p{L}?\p{Ll}/u.test(line) && goesOn.test(found[1] ?? ''))
}
const actAlone = new RegExp(`^(?:${act})${count}(?!.*(?:${scene})${count})`, 'iu')
export const isActHeading = (line: string) => isStageHeading(line) && actAlone.test(line)
// What a heading style in another app can go on with: SCENE 1, THE GARDEN.
const numberedStart = new RegExp(`^(?:${numbered})(?![\\p{L}\\p{N}])`, 'iu')
export const isNumbered = (line: string) => numberedStart.test(line)

// A name in capitals starts dialogue. Notes such as (V.O.) can be in any case.
function isCue(line: string) {
  if (/^@\S/.test(line)) return true
  const name = line.replace(/\([^()]*\)/g, '').trim()
  return name.length <= 40 && /^[\p{Lu}\p{N}]/u.test(name) && /\p{Lu}/u.test(name) && !/\p{Ll}/u.test(name)
}

// While someone is typing, a name with nothing after it still counts as a
// cue, so the line below is already in place for the dialogue.
export function scriptRows(lines: readonly string[], typing = false): Row[] {
  let speaking = false, staged = false
  return lines.map((source, line) => {
    const text = source.trim(), next = lines[line + 1]?.trim(), opens = staged || !lines[line - 1]?.trim()
    staged = false
    if (!text) {
      const waiting = speaking && typing && !lines[line + 1]?.trim() && !!lines[line - 1]?.trim()
      speaking = false
      return {kind:waiting ? 'speech' : 'blank', text, line}
    }
    if (speaking) return {kind:/^\((?:[^)]*|.*\))$/.test(text) ? 'paren' : 'speech', text, line}
    // SCENE 1 or INT. can be on the line below ACT ONE. A Prologue who speaks
    // right below the name is one of the characters.
    if (opens && isStageHeading(text) &&
      !(next && /^\p{L}+[.:]?$/u.test(text) && isCue(text) && !isStageHeading(next) && !isSlug(next))) {
      staged = true
      return {kind:'slug', text, line}
    }
    if (opens && isSlug(text)) return {kind:'slug', text, line}
    if (!lines[line - 1]?.trim()) {
      // FADE IN: opens a script at the left margin, where action goes.
      if (shift.test(text)) return {kind:text.startsWith('FADE IN') ? 'action' : 'shift', text, line}
      if (isCue(text) && (next || typing && next === '' && !lines[line + 2]?.trim())) {
        speaking = true
        return {kind:'cue', text, line}
      }
    }
    return {kind:'action', text, line}
  })
}

// Nothing between backticks needs a backslash. It would print.
const codeOrAngle = /(?<!`)(`+)(?!`)[^]*?(?<!`)\1(?!`)|\\.|</g
// Emphasis is the only Markdown in a script. A dash, a number or an angle
// bracket at the start of a line is just part of the line.
export const inline = (text: string) => isSceneBreak(text) ? text.replace(/[*_~#-]/g, '\\$&') :
  text.replace(codeOrAngle, s => s === '<' ? '\\<' : s).replace(/^(\d*)(?=[-+>#|.)]|\*\s)/, '$1\\').replace(/^(\[[^\]]*\]):/, '$1\\:')

// Return moves on to the next part of the scene. A name and its dialogue
// have no blank line between them.
export function scriptReturn(lines: readonly string[], i: number, atEnd: boolean) {
  const text = lines[i]?.trim()
  if (!text) return '\n'
  const kind = scriptRows([...lines.slice(0, i + 1), '', ''], true)[i]?.kind
  return kind === 'cue' || kind === 'paren' || kind === 'speech' && !atEnd ? '\n' : '\n\n'
}

// The characters that force a format aren't part of the script itself.
export const bare = ({kind, text}: Pick<PrintedRow, 'kind' | 'text'>) =>
  kind === 'slug' ? text.replace(/^\.(?=[^.])/, '') : kind === 'cue' ? text.replace(/^@/, '').replace(/\s*\^$/, '') :
    kind === 'shift' ? text.replace(/^>\s*/, '') : kind === 'center' ? text.replace(/^>\s*|\s*<$/g, '') :
      kind === 'action' && text.startsWith('!') ? text.slice(1) : lyric(text)
const lyric = (text: string) => text.replace(/^~(?![~\d])\s*(.+)$/, (_, words: string) => /[*_]/.test(words) ? words : '*' + words + '*')

// Notes, cut passages, section names and synopses are for the writer. They
// stay in the script and the Fountain file but never reach the printed page.
export type PrintedRow = Omit<Row, 'kind'> & {kind: Row['kind'] | 'center' | 'page'}
const asides = /\/\*[^]*?\*\/|\[\[(?:(?!\n\s*\n)[^])*?\]\]/g
export function printedRows(source: string): PrintedRow[] {
  // A line holding only a note goes entirely, so it never splits a speech.
  const text = source.replace(/\r\n?/g, '\n').replace(pastedBreak, '\n')
    .replace(asides, '\0').replace(/^[ \t\0]*\0[ \t\0]*(?:\n|$)/gm, '').replace(/ ?\0/g, '')
  return scriptRows(text.split('\n')).map(row => {
    const {kind, text} = row
    if (kind !== 'action') return row
    return {...row, kind:/^={3,}$/.test(text) ? 'page' : /^(?:#+\s|=(?!=))/.test(text) ? 'blank' :
      /^>.*<$/.test(text) ? 'center' : /^>/.test(text) ? 'shift' : kind}
  })
}

export function scriptHtml(source: string) {
  const rows = printedRows(source)
  return rows.map((row, i) => {
    if (row.kind === 'blank') return ''
    if (row.kind === 'page') return '<hr class="page">'
    const text = bare(row)
    const html = /[*_~=[`\\]/.test(text) ? markdown(inline(text)).replace(/^<p[^>]*>|<\/p>\s*$/g, '') : escape(text)
    // Lines inside one paragraph of action stay together.
    const joined = row.kind === 'action' && rows[i - 1]?.kind === 'action'
    return `<p class="${row.kind}${joined ? ' joined' : ''}" dir="auto">${html}</p>`
  }).filter(Boolean).join('\n')
}

// Other apps need a blank line under a heading and a full stop before one that
// isn't INT. or EXT. They only see a transition when it ends in TO: or is
// marked with an arrow. Capitals that would become a name below that line are
// marked as action. Notes and cuts stay as they are.
function portable(source: string) {
  const text = source.replace(/\r\n?/g, '\n'), lines = text.split('\n')
  const cuts = Array.from(text.matchAll(asides), m => [m.index, m.index + m[0].length] as const)
  const inside = (pos: number) => cuts.some(([from, to]) => from <= pos && pos < to)
  let at = 0, below = false
  const out = scriptRows(lines).map(({kind, text}, i) => {
    let line = lines[i] ?? ''
    const end = at + line.length, next = lines[i + 1]?.trim()
    if (kind === 'shift' && !/^>| TO:$/.test(text) && !inside(at)) line = '> ' + text
    if (kind === 'slug' && !isSlug(text) && !inside(at)) line = '.' + text
    if (below && kind !== 'slug' && scriptRows([line, next ?? ''])[0]?.kind !== 'action') line = line.replace(/\S/, '!$&')
    below = (kind === 'slug' || kind === 'shift') && !!next && !inside(end)
    at = end + 1
    return line + (below ? '\n' : '')
  }).join('\n')
  return sameOnPage(text, out) ? out : text
}
const sameOnPage = (a: string, b: string) => {
  const [before, after] = [a, b].map(text => printedRows(text).filter(row => row.kind !== 'blank').map(row => row.kind + ' ' + bare(row)))
  return !!before && before.length === after?.length && before.every((row, i) => row === after[i])
}

// Fountain keeps the title in a short block at the top of the file.
const field = /^(?:title|credit|authors?|source|draft date|date|contact|copyright|notes|revision)[ \t]*:/i
export function readFountain(source: string): {title: string, front?: string, text: string} {
  const lines = source.replace(/^\uFEFF/, '').split('\n')
  if (!field.test(lines[0] ?? '')) return {title:'', text:source}
  // Some files leave out the blank line. The title page then ends at the first
  // line at the margin that neither names a field nor fills an empty one.
  let empty = false
  const end = lines.findIndex(line => {
    if (/^[ \t]+\S/.test(line)) return empty = false
    if (!line.trim() || isSlug(line) || shift.test(line.trim())) return true
    if (!/^\p{L}[\p{L} ]*:/u.test(line)) return !empty
    empty = /:[ \t]*$/.test(line)
    return false
  })
  const head = end < 0 ? lines : lines.slice(0, end)
  const at = head.findIndex(line => /^title[ \t]*:/i.test(line))
  const rest = at < 0 ? [] : head.slice(at + 1)
  const stop = rest.findIndex(line => !/^[ \t]/.test(line))
  const title = at < 0 ? '' : [head[at]?.replace(/^[^:]*:/, '') ?? '', ...(stop < 0 ? rest : rest.slice(0, stop))]
    .map(line => line.replace(/[*_]/g, '').trim()).filter(Boolean).join(' ')
  // What else the title page says. A field can go on below its name.
  const others = at < 0 ? head : [...head.slice(0, at), ...(stop < 0 ? [] : rest.slice(stop))]
  const front = others.join('\n').replace(/\r|[*_]/g, '').replace(/\n[ \t]+/g, ' ').replace(/:[ \t]+/g, ': ').trim()
  const body = end < 0 ? [] : lines.slice(end).join('\n').replace(/^(?:[ \t]*\n)+/, '').split('\n')
  // Drop the arrow or full stop writeFountain puts before a line Wordhoard already knows.
  return {title, ...(front && {front}), text:body.map((line, i) => {
    const heading = /^\.(.+?)\r?$/.exec(line)?.[1]
    if (heading && isStageHeading(heading) && !body[i - 1]?.trim() && scriptRows([heading, body[i + 1] ?? ''])[0]?.kind === 'slug') return line.slice(1)
    const text = /^> (.+?)\r?$/.exec(line)?.[1]
    return text && !text.endsWith(' TO:') && !body[i - 1]?.trim() && scriptRows([text])[0]?.kind === 'shift' ? line.slice(2) : line
  }).join('\n')}
}

// Exported acts are top-level sections, and so are the ones a writer adds to
// an outline. A comment above the script says which are which. Without it, or
// with sections added or removed in another app, the script stays in one piece.
const section = /^#[ \t]+\S/
const actList = /^\/\* Wordhoard acts: ([\d, ]+) of (\d+) \*\/\r?\n(?:\r?\n)?/
export function fountainActs(source: string) {
  const [comment = '', list = '', count] = actList.exec(source) ?? []
  const lines = source.slice(comment.length).split('\n'), starts = lines.flatMap((line, i) => section.test(line) ? [i] : [])
  if (!comment || starts.length !== Number(count)) return [{title:'', text:lines.join('\n')}]
  const acts = list.split(',').flatMap(n => starts[Number(n) - 1] ?? [])
  const parts = [0, ...acts].map((from, i) => ({title:i ? lines[from]?.slice(1).trim() ?? '' : '',
    text:lines.slice(from + (i ? 1 : 0), acts[i]).join('\n').replace(/^(?:[ \t\r]*\n)+/, '').trimEnd()}))
  return parts.filter((act, i) => i || act.text)
}

export function writeFountain(title: string, acts: readonly {title: string, text: string}[], author = '') {
  const flat = (s: string) => s.replace(/\s+/g, ' ').trim()
  const head = ['Title: ' + flat(title), ...(author ? ['Credit: Written by', 'Author: ' + flat(author)] : [])]
  const texts = acts.map(act => portable(act.text.trim())), titled = acts.length > 1 || !!acts[0]?.title
  const file = (body: string[]) => head.join('\n') + '\n\n' + body.join('\n\n') + '\n'
  if (!titled) return file(texts)
  let count = 0
  const places = texts.map(text => {
    const place = ++count
    count += text.split('\n').filter(line => section.test(line)).length
    return place
  })
  return file([`/* Wordhoard acts: ${places.join(', ')} of ${count} */`, ...acts.map(({title}, i) => '# ' + (flat(title) || 'Act ' + (i + 1)) + '\n\n' + texts[i])])
}
