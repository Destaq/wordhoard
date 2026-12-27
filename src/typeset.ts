import type { Span } from './book-content.ts'
import { drawnEm, DrawnFont, EmbeddedFont, emoji, point, type Draw, type Drawing } from './pdf.ts'
import type { Font } from './sfnt.ts'

// Set paragraphs the way TeX does: weigh every way to break a paragraph into
// lines and keep the one with the most even spaces.
export interface Look {
  size: number
  bold?: boolean
  italic?: boolean
  code?: boolean
  caps?: boolean
  track?: number
  rise?: number
  strike?: boolean
  mark?: boolean
  href?: string
  note?: number
}
export interface Mark { kind: 'strike' | 'mark' | 'link' | 'note', x: number, width: number, size: number, href?: string, note?: number }
export interface Line {
  content: string
  marks: Mark[]
  width: number
  x: number
  size: number
  hyphen?: boolean
}
export interface Setting {
  width: number
  align?: 'justify' | 'left' | 'center' | 'right'
  indent?: number
  // Set the opening words in small capitals.
  opening?: boolean
  hyphenate?: boolean
  rtl?: boolean
}

interface Run { font: EmbeddedFont | DrawnFont, glyphs: string, width: number }
interface Word { runs: Run[], width: number, at: number[] }
interface Box { kind: 'box', word: string, from: number, to: number, look: Look, width: number }
interface Glue { kind: 'glue', width: number, stretch: number, shrink: number, look: Look }
interface Penalty { kind: 'penalty', width: number, cost: number, hyphen: boolean, look: Look }
type Item = Box | Glue | Penalty

const never = 10000
const wide = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]/u
const unspaced = /[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u
const noStart = /^[\p{Pe}\p{Pf}、。，．・：；？！ー々ぁぃぅぇぉっゃゅょァィゥェォッャュョ…‥,.!?:;]/u, noEnd = /[\p{Ps}\p{Pi}]$/u
const rightward = /[\p{Script=Arabic}\p{Script=Hebrew}]/u

// How far a character hangs into the margin, as a share of its own width.
// Punctuation that lines up exactly makes an edge look ragged.
const hangRight: Record<string, number> = {'-':.55, '‐':.55, ',':.6, '.':.6, '–':.25, '—':.15, ':':.3, ';':.3, '’':.55, '”':.4, '“':.4, '‘':.5, '!':.1, '?':.1, '…':.15, '»':.2}
const hangLeft: Record<string, number> = {'“':.4, '‘':.55, '„':.3, '«':.2, '—':.1, '”':.4, '’':.55}

export interface Fonts { text: [Font, Font, Font, Font], code: Font[][] }

export class Setter {
  readonly fonts: (EmbeddedFont | DrawnFont)[] = []
  private readonly text: EmbeddedFont[]
  private readonly mono: EmbeddedFont[][]
  private readonly drawn = new Map<string, {drawing: Drawing, run: Run}>()
  private readonly words = new Map<string, Word>()
  private readonly draw?: Draw
  private readonly hyphens: (word: string) => number[]
  private readonly graphemes = new Intl.Segmenter(undefined, {granularity:'grapheme'})
  private readonly segments = new Intl.Segmenter(undefined, {granularity:'word'})
  missing = 0

  constructor(fonts: Fonts, hyphens: (word: string) => number[], draw?: Draw) {
    const embed = (font: Font) => {
      const use = new EmbeddedFont(font, 'F' + (this.fonts.length + 1))
      this.fonts.push(use)
      return use
    }
    this.text = fonts.text.map(embed)
    this.mono = fonts.code.map(style => style.map(embed))
    this.hyphens = hyphens
    this.draw = draw
  }

  private faces(look: Look) {
    const style = (look.bold ? 2 : 0) + (look.italic ? 1 : 0)
    return look.code ? this.mono[style] ?? [] : [this.text[style]!]
  }

  space(look: Look) {
    const font = this.faces(look)[0]!, glyph = font.font.glyph(32) ?? 0
    return {font, code:font.code(glyph, ' '), width:font.font.width(glyph) / font.font.units}
  }

  // Measure a word in ems and note where each of its characters begins.
  shape(text: string, look: Look): Word {
    const key = (look.bold ? 'b' : '') + (look.italic ? 'i' : '') + (look.code ? 'c' : '') + (look.caps ? 's' : '') + (look.track ? 't' : '') + ' ' + text
    let word = this.words.get(key)
    if (!word) {
      word = this.build(text, look)
      this.words.set(key, word)
    }
    return word
  }

  private build(text: string, look: Look): Word {
    const faces = this.faces(look), runs: Run[] = [], at = [0]
    let total = 0
    // Drawing the marks along with an Arabic or Hebrew word puts them on its left.
    const whole = rightward.test(text) && !/\p{Script=Latin}/u.test(text)
    // The book's typeface has letters in a box where a flag belongs.
    const covers = (part: string) => whole || emoji.test(part) || /^\p{M}|.\p{M}/u.test(part) ? undefined :
      faces.find(face => Array.from(part).every(c => face.font.glyph(c.codePointAt(0)!) !== undefined))
    let pending: string[] = [], face: EmbeddedFont | undefined
    const flush = () => {
      if (!pending.length) return
      if (face) this.embed(pending, face, look, runs, width => at.push(total += width))
      else this.sketch(pending, look, runs, width => at.push(total += width))
      pending = []
    }
    for (const {segment} of this.graphemes.segment(text)) {
      if (segment === '\xad' || segment === '\u200b') { flush(); at.push(total); continue }
      const next = covers(segment)
      if (pending.length && next !== face) flush()
      face = next
      pending.push(segment)
    }
    flush()
    return {runs, width:total, at}
  }

  private embed(parts: string[], face: EmbeddedFont, look: Look, runs: Run[], step: (width: number) => void) {
    const {font} = face, glyphs: {glyph: number, text: string, span: number[]}[] = []
    for (const part of parts) {
      const points = Array.from(part)
      for (const [i, c] of points.entries()) {
        let glyph = font.glyph(c.codePointAt(0)!) ?? 0
        if (look.caps) glyph = font.smallCaps.get(glyph) ?? glyph
        if (!look.code) glyph = font.oldFigures.get(glyph) ?? glyph
        // One entry for each code unit, so offsets match the string.
        glyphs.push({glyph, text:c, span:[...Array(c.length - 1).fill(0), i === points.length - 1 ? 1 : 0]})
      }
    }
    let string = '<', width = 0
    for (let i = 0; i < glyphs.length; i++) {
      const first = glyphs[i]!
      let {glyph, text} = first, count = 1
      if (!look.track && !look.code) for (const ligature of font.ligatures.get(glyph) ?? []) {
        if (!ligature.rest.every((g, n) => glyphs[i + 1 + n]?.glyph === g)) continue
        glyph = ligature.glyph
        count += ligature.rest.length
        text = glyphs.slice(i, i + count).map(g => g.text).join('')
        break
      }
      let advance = font.width(glyph)
      string += face.code(glyph, text)
      const next = glyphs[i + count], after = next && font.ligatures.get(next.glyph)
        ?.find(l => l.rest.every((g, n) => glyphs[i + count + 1 + n]?.glyph === g))
      const kern = next && !look.code ? font.kern(glyph, !look.track && after ? after.glyph : next.glyph) : 0
      if (kern) { string += `>${point(-kern * 1000 / font.units)}<`; advance += kern }
      width += advance
      // Share a ligature's width between its letters.
      const units = Array.from({length:count}, (_, n) => glyphs[i + n]!.span.length).reduce((a, b) => a + b)
      for (let n = 0; n < units; n++) step(advance / units / font.units)
      i += count - 1
    }
    runs.push({font:face, glyphs:(string + '>').replaceAll('<>', ''), width:width / font.units})
  }

  // The system draws what the book fonts can't. Scripts that join their
  // letters are drawn a word at a time.
  private sketch(parts: string[], look: Look, runs: Run[], step: (width: number) => void) {
    const pieces: string[] = [], rtl = parts.some(part => rightward.test(part))
    let joined = false
    for (const part of parts) {
      const alone = !rtl && (wide.test(part) || emoji.test(part) || /\p{Extended_Pictographic}/u.test(part))
      if (joined && !alone) pieces.push(pieces.pop() + part)
      else pieces.push(part)
      joined = !alone
    }
    for (const text of pieces) {
      const key = (look.bold ? 'b' : '') + (look.italic ? 'i' : '') + (look.code ? 'c' : '') + ' ' + text
      let found = this.drawn.get(key)
      if (!found) {
        const drawing = this.draw?.(text, look)
        if (!drawing) {
          this.missing++
          const font = this.faces(look)[0]!, width = font.font.width(0) / font.font.units
          runs.push({font, glyphs:'<' + font.code(0, text) + '>', width})
          for (let i = 0; i < text.length; i++) step(width / text.length)
          continue
        }
        let font = this.fonts.findLast(f => f instanceof DrawnFont)
        if (!font || font.full) {
          font = new DrawnFont('F' + (this.fonts.length + 1))
          this.fonts.push(font)
        }
        found = {drawing, run:{font, glyphs:'<' + font.code(drawing, text) + '>', width:drawing.width / drawnEm}}
        this.drawn.set(key, found)
      }
      runs.push(found.run)
      for (let i = 0; i < text.length; i++) step(found.run.width / text.length)
    }
  }

  measure(text: string, look: Look) {
    return this.shape(text, look).width * look.size + this.tracking(text, look)
  }
  // The space added between letters. An emoji is one letter, however many
  // code points it has.
  private tracking(text: string, look: Look) {
    return look.track ? look.track * Array.from(this.graphemes.segment(text)).length : 0
  }

  private items(spans: readonly (Span & {look: Look})[], hyphenate: boolean, limit: number) {
    const items: Item[] = []
    const glue = (look: Look, fixed = false) => {
      const width = this.space(look).width * look.size
      if (fixed) items.push({kind:'penalty', width:0, cost:never, hyphen:false, look})
      const em = look.code ? 0 : look.size
      items.push({kind:'glue', width:width + (look.track ?? 0), stretch:em * .14, shrink:em * .045, look})
    }
    const box = (word: string, from: number, to: number, look: Look) => {
      const {at} = this.shape(word, look)
      const width = ((at[to] ?? 0) - (at[from] ?? 0)) * look.size + this.tracking(word.slice(from, to), look)
      items.push({kind:'box', word, from, to, look, width})
    }
    const penalty = (cost: number, hyphen: boolean, look: Look, width = 0) => items.push({kind:'penalty', width, cost, hyphen, look})
    const joined = (index: number, step: number) => {
      const near = spans[index + step]
      return !!near && near.note === undefined && /[\p{L}\p{M}]/u.test(step < 0 ? near.text.slice(-1) : near.text.charAt(0))
    }
    for (const [index, span] of spans.entries()) {
      const {look} = span, text = span.text.normalize('NFC')
      for (const part of text.split(/([ \n\xa0\u202f\t])/)) {
        if (!part) continue
        if (part === '\n') { penalty(-never, false, look); continue }
        if (part === ' ' || part === '\t') { glue(look); continue }
        if (part === '\xa0' || part === '\u202f') { glue(look, true); continue }
        // A hyphen at the end of a line would look like part of an address.
        const whole = look.code || /:\/\/|\bwww\.|\w@\w/i.test(part)
        for (const word of this.divide(part)) {
          // A word drawn by the system has no smaller parts to break at.
          const too = this.measure(word.text, look) > limit
          if (word.join) penalty(word.join === 'dash' ? 20 : 0, false, look)
          else if (word.cjk) items.push({kind:'glue', width:0, stretch:look.size * .06, shrink:look.size * .01, look})
          const breaks: number[] = []
          if (hyphenate && !whole && !look.caps && !too && word.text.length > 4 && !/\p{L}[-‐–]|[-‐–]\p{L}/u.test(word.text))
            for (const m of word.text.matchAll(/(?<![\p{L}\p{M}\p{N}'’])\p{L}{5,}(?![\p{L}\p{M}\p{N}'’])/gu)) {
              if (!m.index && joined(index, -1) || m.index + m[0].length === part.length && joined(index, 1)) continue
              for (const at of this.hyphens(m[0])) breaks.push(m.index + at)
            }
          const long = too && !whole && /^[^\p{L}]*(\p{L}{5,})[^\p{L}\p{N}]*$/u.exec(word.text)
          const proper = new Set(long ? this.hyphens(long[1]!).map(at => at + word.text.indexOf(long[1]!)) : [])
          // Never split an emoji made of several, such as a family.
          if (too) for (const {index} of this.graphemes.segment(word.text)) if (index) breaks.push(index)
          let from = 0
          for (const at of breaks) {
            box(word.text, from, at, look)
            penalty(!too || proper.has(at) ? 50 : 500, !too || proper.has(at), look, too && !proper.has(at) ? 0 : this.shape('-', look).width * look.size)
            from = at
          }
          box(word.text, from, word.text.length, look)
        }
      }
    }
    return items
  }

  private divide(text: string): {text: string, join?: 'dash', cjk?: boolean}[] {
    if (wide.test(text)) {
      const out: {text: string, cjk?: boolean}[] = []
      for (const {segment} of this.graphemes.segment(text)) {
        const last = out.at(-1)
        if (last && (!wide.test(segment) && !wide.test(last.text.slice(-1)) || noStart.test(segment) || noEnd.test(last.text))) last.text += segment
        else out.push({text:segment, cjk:!!last})
      }
      return out
    }
    if (unspaced.test(text)) return Array.from(this.segments.segment(text), ({segment}, i) => ({text:segment, cjk:i > 0}))
    // A line can end after a dash or the hyphen in a compound, and in an address after a slash.
    const parts = text.split(/(?<=[^\s—“‘(]—)(?=[^\s—”’)\].,;:!?…])|(?<=[\p{L}\p{N}]{2}[-‐–])(?=[\p{L}\p{N}]{2})|(?<=\w[/&?])(?=\w)/u)
    return parts.map((text, i) => ({text, join:i ? 'dash' : undefined}))
  }

  // Typewriter text fills each line in turn.
  private fill(items: Item[], width: number, indent: number) {
    const ends: number[] = []
    let length = indent, at = -1, since = 0
    for (const [i, item] of items.entries()) {
      if (item.kind === 'penalty') {
        if (item.cost <= -never) { ends.push(i); length = 0; at = -1 }
        else if (item.cost < never && !item.hyphen && length <= width) { at = i; since = length }
        continue
      }
      if (item.kind === 'glue') {
        if (items[i - 1]?.kind === 'box') { at = i; since = length }
        if (length || ends.length === 0) length += item.width
        continue
      }
      length += item.width
      if (length <= width + .01 || at < 0) continue
      ends.push(at)
      length -= since + (items[at]!.kind === 'glue' ? items[at]!.width : 0)
      at = -1
    }
    ends.push(items.length)
    return ends
  }

  // Find the least bad set of breaks. Each entry is the index of the item
  // that ends a line.
  private breaks(items: Item[], width: number, indent: number, justify: boolean, tolerance: number, hyphenate: boolean, balance: boolean) {
    interface Node { at: number, start: number, score: number, fit: number, hyphen: boolean, previous?: Node }
    const n = items.length, W = new Float64Array(n + 1), Y = new Float64Array(n + 1), Z = new Float64Array(n + 1)
    for (const [i, item] of items.entries()) {
      const glue = item.kind === 'glue'
      W[i + 1] = W[i]! + (item.kind === 'penalty' ? 0 : item.width)
      Y[i + 1] = Y[i]! + (glue ? item.stretch : 0)
      Z[i + 1] = Z[i]! + (glue ? item.shrink : 0)
    }
    const next = (i: number) => {
      while (i < n && items[i]!.kind !== 'box') i++
      return i
    }
    let active: Node[] = [{at:-1, start:next(0), score:0, fit:1, hyphen:false}]
    let forced: Node | undefined
    for (let i = 0; i <= n; i++) {
      const item = items[i], end = !item || item.kind === 'penalty' && item.cost <= -never
      if (item && !end) {
        if (item.kind === 'box') continue
        if (item.kind === 'glue' && items[i - 1]?.kind !== 'box') continue
        if (item.kind === 'penalty' && (item.cost >= never || item.hyphen && !hyphenate)) continue
      }
      const hyphen = item?.kind === 'penalty' && item.hyphen, cost = item?.kind === 'penalty' && !end ? item.cost : 0
      const best: (Node | undefined)[] = [], kept: Node[] = []
      let last: Node | undefined
      for (const node of active) {
        let length = W[i]! - W[node.start]! + (hyphen ? item.width : 0) + (node.at < 0 ? indent : 0)
        if (node.start > i) length = 0
        length -= this.hang(items, node.start, i, justify, node.at < 0)
        const spare = width - length, em = items[0]?.look.size ?? 10
        // Letters can give way by about one part in a hundred.
        const stretch = justify ? Y[i]! - Y[node.start]! + length * .012 : balance ? width * .25 : em * 3
        const shrink = justify ? Z[i]! - Z[node.start]! + length * .012 : .01
        let ratio = spare < 0 ? spare / shrink : end && !balance ? 0 : spare / Math.max(stretch, .01)
        if (ratio < -1 - 1e-6) { last = !last || node.score < last.score ? node : last; continue }
        if (!end) kept.push(node)
        if (ratio > tolerance) continue
        ratio = Math.min(ratio, 30)
        const badness = 100 * Math.abs(ratio) ** 3, fit = ratio < -.5 ? 0 : ratio <= .5 ? 1 : ratio <= 1 ? 2 : 3
        let score = (1 + badness + cost) ** 2
        if (hyphen && node.hyphen) score += 8000
        if (end && !item && node.hyphen) score += 5000
        if (Math.abs(fit - node.fit) > 1) score += 3000
        // Avoid a last line with only a syllable or a very short word.
        if (end && node.at >= 0 && length < width * .1) score += 12000
        score += node.score
        if (score < (best[fit]?.score ?? Infinity))
          best[fit] = {at:i, start:next(i), score, fit, hyphen, previous:node}
      }
      const found = best.filter(b => b !== undefined)
      if (!found.length && !kept.length && last) {
        if (tolerance < 1e3) return
        // Nothing fits, so let this one line run over.
        found.push({at:i, start:next(i), score:last.score + 1e8, fit:0, hyphen, previous:last})
      }
      if (end) {
        const node = found.sort((a, b) => a.score - b.score)[0]
        if (!node) {
          if (tolerance < 1e3) return
          forced = active[0]
          break
        }
        active = [node]
        forced = node
      } else active = [...kept, ...found]
    }
    const out: number[] = []
    for (let node = forced; node && node.at >= 0; node = node.previous) out.unshift(node.at)
    if (out.at(-1) !== n) out.push(n)
    return out
  }

  private hang(items: Item[], start: number, end: number, justify: boolean, first: boolean) {
    if (!justify) return 0
    let last = end - 1
    while (last >= start && items[last]!.kind !== 'box') last--
    return (first ? 0 : this.hangs(items[start], true)) + this.hangs(items[last], false, items[end])
  }
  private hangs(item: Item | undefined, left: boolean, at?: Item) {
    if (item?.kind !== 'box' || item.look.code || item.look.rise) return 0
    const c = !left && at?.kind === 'penalty' && at.hyphen ? '-' : left ? item.word.charAt(item.from) : item.word.charAt(item.to - 1)
    const share = (left ? hangLeft : hangRight)[c]
    return share ? this.shape(c, item.look).width * item.look.size * share : 0
  }

  paragraph(spans: readonly Span[], look: Look, setting: Setting): Line[] {
    // As in the editor, the first letter of a paragraph sets its direction.
    const letter = spans.map(s => s.note === undefined && /\p{L}/u.exec(s.text)?.[0]).find(Boolean)
    if (letter) setting = {...setting, rtl:rightward.test(letter)}
    const {width, align = 'justify', indent = 0} = setting
    let styled: (Span & {look: Look})[] = spans.map(({text, note, ...format}) => note === undefined ? {text, look:{...look, ...format, code:format.code || look.code}} :
      {text, note, look:{...look, ...format, note:note || undefined, size:look.size * .66, rise:look.size * .36}})
    for (const s of styled) if (s.look.code && !look.code) s.look.size *= .84
    if (setting.opening) styled = opening(styled)
    const hyphenate = align === 'justify' && setting.hyphenate !== false
    const items = this.items(styled, hyphenate, width - indent), justify = align === 'justify'
    if (!items.some(item => item.kind === 'box')) return []
    const balance = align === 'center'
    let ends = look.code && !justify && !balance ? this.fill(items, width, indent) : undefined
    if (!ends) for (const [tolerance, hyphens] of [[1, false], [1.6, true], [4, true], [Infinity, true]] as const) {
      ends = this.breaks(items, width, indent, justify, tolerance, hyphens, balance)
      if (ends) break
    }
    const lines: Line[] = []
    let from = 0
    for (const end of ends ?? [items.length]) {
      while (from < end && items[from]!.kind !== 'box') from++
      lines.push(this.line(items, from, end, setting, lines.length ? 0 : indent, end >= items.length || (items[end] as Penalty).cost <= -never, look))
      from = end
    }
    return lines
  }

  private line(items: Item[], from: number, end: number, {width, align = 'justify', rtl}: Setting, indent: number, last: boolean, look: Look): Line {
    interface Part { word?: Word, text: string, look: Look, width: number, stretch: number, shrink: number, level: number, broken?: boolean }
    const parts: Part[] = [], stop = items[end], broken = stop?.kind === 'penalty' && stop.hyphen
    let to = end
    while (to > from && items[to - 1]!.kind !== 'box') to--
    for (let i = from; i < to; i++) {
      const item = items[i]!
      if (item.kind === 'penalty') continue
      if (item.kind === 'glue') { parts.push({text:' ', look:item.look, width:item.width, stretch:item.stretch, shrink:item.shrink, level:-1}); continue }
      let stop = item.to
      while (i + 2 < to) {
        const next = items[i + 2]
        if (items[i + 1]!.kind !== 'penalty' || next?.kind !== 'box' || next.from !== stop || next.word !== item.word || next.look !== item.look) break
        stop = next.to
        i += 2
      }
      const text = item.word.slice(item.from, stop), word = this.shape(text, item.look)
      parts.push({word, text, look:item.look, width:word.width * item.look.size + this.tracking(text, item.look),
        stretch:0, shrink:0, level:rightward.test(text) ? 1 : !/[\p{L}\p{N}]/u.test(text) ? -1 : rtl ? 2 : 0})
    }
    if (broken) {
      const at = parts.at(-1)?.look ?? look, word = this.shape('-', at)
      parts.push({word, text:'-', look:at, width:word.width * at.size, stretch:0, shrink:0, level:0, broken:true})
    }
    if (rtl || parts.some(p => p.level === 1)) order(parts, !!rtl)
    const natural = parts.reduce((n, p) => n + p.width, 0), justify = align === 'justify'
    const left = justify && !indent && !rtl ? this.hangs(items[from], true) : 0
    const right = justify && !rtl ? this.hangs(items[to - 1], false, items[end]) : 0
    const room = width - indent + left + right
    let spread = 0, scale = 1
    if (justify && (!last || natural > room)) {
      const spare = room - natural, give = parts.reduce((n, p) => n + (spare > 0 ? p.stretch : p.shrink), 0)
      // Share what's left between the spaces and the letters.
      const total = give + natural * .012
      scale = 1 + Math.max(-1.5, Math.min(1, spare / total)) * .012
      const rest = room - natural * scale
      spread = give ? rest / scale / give : 0
      if (!give) scale = Math.min(1.012, Math.max(.9, room / natural))
    } else if (natural > room) scale = Math.max(.8, room / natural)
    const actual = parts.reduce((n, p) => n + p.width + (p.word ? 0 : spread * (room > natural * scale ? p.stretch : p.shrink)), 0) * scale
    const x = align === 'center' ? (width - actual) / 2 : align === 'right' || rtl && justify ? width - indent - actual : indent - left
    return {...this.emit(parts, spread, scale, room > natural * scale), width:actual, x, size:look.size, hyphen:broken}
  }

  private emit(parts: {word?: Word, text: string, look: Look, width: number, stretch: number, shrink: number, broken?: boolean}[], spread: number, scale: number, loose: boolean) {
    const marks: Mark[] = []
    let out = scale === 1 ? '' : point(scale * 100) + ' Tz ', open = false, x = 0, font = '', size = 0, rise = 0, track = 0
    const close = () => { if (open) { out += ']TJ '; open = false } }
    const state = (name: string, look: Look) => {
      if (name !== font || look.size !== size) { close(); out += `/${name} ${point(look.size)} Tf `; font = name; size = look.size }
      if ((look.rise ?? 0) !== rise) { close(); rise = look.rise ?? 0; out += point(rise) + ' Ts ' }
      if ((look.track ?? 0) !== track) { close(); track = look.track ?? 0; out += point(track) + ' Tc ' }
      if (!open) { out += '['; open = true }
    }
    for (const part of parts) {
      const {look} = part, start = x
      if (!part.word) {
        const space = this.space(look), extra = spread * (loose ? part.stretch : part.shrink)
        if (part.width) {
          state(space.font.name, {...look, rise:look.note ? look.rise : 0})
          out += `<${space.code}>` + (Math.abs(extra) > .001 ? point(-extra * 1000 / look.size) : '')
        } else if (open && size) out += point(-extra * 1000 / size)
        x += (part.width + extra) * scale
      } else {
        for (const run of part.word.runs) {
          if (part.broken) { state(run.font.name, look); close(); out += '/Span<</ActualText<FEFF00AD>>>BDC [' + run.glyphs + ']TJ EMC ' }
          else { state(run.font.name, look); out += run.glyphs }
        }
        x += part.width * scale
      }
      const add = (kind: Mark['kind'], more: Partial<Mark> = {}) => {
        const previous = marks.findLast(m => m.kind === kind)
        if (previous && previous.href === more.href && previous.note === more.note && Math.abs(previous.x + previous.width - start) < .01) previous.width = x - previous.x
        else if (part.word) marks.push({kind, x:start, width:x - start, size:look.size, ...more})
      }
      if (look.strike) add('strike')
      if (look.mark) add('mark')
      if (look.href) add('link', {href:look.href})
      if (look.note) add('note', {note:look.note})
    }
    close()
    if (rise) out += '0 Ts '
    if (track) out += '0 Tc '
    if (scale !== 1) out += '100 Tz '
    return {content:out, marks}
  }
}

// Put a line's words in reading order for each script. Mixed text runs in the
// paragraph's direction and changes direction inside a foreign phrase.
function order(parts: {level: number}[], rtl: boolean) {
  const base = rtl ? 1 : 0
  for (const [i, part] of parts.entries()) if (part.level < 0) {
    const left = parts[i - 1]?.level ?? base, right = parts.slice(i + 1).find(p => p.level >= 0)?.level ?? base
    part.level = left === right ? left : base
  }
  for (let level = 2; level >= 1; level--) for (let i = 0; i < parts.length; i++) {
    if (parts[i]!.level < level) continue
    let end = i
    while (end < parts.length && parts[end]!.level >= level) end++
    parts.splice(i, end - i, ...parts.slice(i, end).reverse())
    i = end
  }
}

// Small capitals for the first few words, stopping at the first pause.
function opening(spans: (Span & {look: Look})[]) {
  const first = spans[0]
  if (!first || first.note !== undefined || first.code || first.bold || first.italic) return spans
  const match = /^[“‘„«\xa0—]*\p{L}[\p{L}'’]*(?: [\p{L}'’]+){0,3}(?=[ ,.;:—…!?])/u.exec(first.text)
  if (!match || match[0].length > 40 || !/\p{Ll}/u.test(match[0]) || first.text.length < 60 && spans.length === 1) return spans
  const {text} = first, end = match[0].length
  return [{...first, text:text.slice(0, end), look:{...first.look, caps:true, track:first.look.size * .035}},
    {...first, text:text.slice(end)}, ...spans.slice(1)]
}
