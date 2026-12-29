import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { load, readPdf } from './pdf-text.ts'
import { fingerprint, novel, prose, samples } from './pdf-samples.ts'
import { readBook, type Book } from '../src/book-content.ts'
import { bookPdf } from '../src/book-pdf.ts'
import { marginProblems, pageShape, readLayout, sizes, type Margins, type PageLayout, type SizeName } from '../src/pdf-pages.ts'

const names = Object.keys(sizes) as SizeName[]
const make = async (book: Book, size: SizeName, layout?: PageLayout, large = false) => {
  const {file} = await bookPdf(book, {size, large, layout, author:'Ada Nováková', load})
  return {file, ...readPdf(file)}
}
const near = (a: number, b: number, by = .01) => assert.ok(Math.abs(a - b) < by, `${a} isn’t ${b}`)

test('with the defaults, a PDF is the same as in 1.0.7', async () => {
  // Taken from the code of 1.0.7, before it had a page layout. The Hebrew book
  // differs only in the name of its contents, which was English until 1.2.1.
  const before = {
    'novel paperback': ['9a8327f94b3e6286', '0fa6bbd94b82905c'], 'novel trade': ['0f3ff5856172791b', '85691688b089c507'],
    'novel a5': ['7487beb48a8b25c1', '072c7eaee0ffe137'], 'novel pocket': ['dacbc169bcc483b6', '64d1bda4e2b6571c'],
    'novel letter': ['8ee4400fe381731f', '9edc738e0bcd8961'], 'novel a4': ['38368ee0594c3386', '992110ccc58030d4'],
    'rightward paperback': ['e2c636cefd8e3c51', 'f40712d8a3dedca7'], 'rightward pocket': ['fe6653efe76f89af', '60b1f3c83cf1cef6'],
    'rightward a4': ['63e87f8bd248de79', '021e488fd56ad2f2'], 'story paperback': ['d22314dc8aca720e', 'c78ae76275c980f6'],
    'story letter': ['22d5706026abe6a8', 'e80fa72b46d0431a'], 'journal a5': ['4ef4d5987d717bad', '21299b954e1d04fa'],
    'journal letter': ['c61e3b407ce899b8', 'fefa32fbacd9d56c'],
  }
  for (const [key, prints] of Object.entries(before)) {
    const [name, size] = key.split(' ') as [string, SizeName]
    for (const large of [false, true]) {
      assert.equal(fingerprint((await make(samples[name]!, size, undefined, large)).file), prints[Number(large)], key)
      // Choosing what the size already has changes nothing either.
      assert.equal(fingerprint((await make(samples[name]!, size, {facing:sizes[size].bound}, large)).file), prints[Number(large)], key)
    }
  }
})

test('presets change the margins and keep the page whole', () => {
  for (const size of names) for (const large of [false, true]) for (const facing of [true, false]) {
    const [narrow, regular, wide] = (['narrow', undefined, 'wide'] as const).map(margins => pageShape(size, large, {margins, facing}))
    for (const side of ['top', 'inside', 'outside'] as const)
      assert.ok(narrow!.margins[side] < regular!.margins[side] && regular!.margins[side] < wide!.margins[side], `${size} ${side}`)
    assert.ok(narrow!.lines > regular!.lines && regular!.lines > wide!.lines, size)
    for (const shape of [narrow!, regular!, wide!]) {
      assert.deepEqual(marginProblems(size, shape.margins), {}, 'a preset is always a valid start for Custom')
      assert.equal(shape.margins.inside > shape.margins.outside + .01, facing)
      near(shape.margins.inside + shape.measure + shape.margins.outside, shape.width)
    }
  }
})

test('custom margins start from a preset without moving a line', () => {
  for (const size of names) for (const large of [false, true]) for (const margins of ['narrow', undefined, 'wide'] as const) {
    const from = pageShape(size, large, {margins}), parts = sizes[size].metric ? 254 / 72 : 100 / 72
    const own = Object.fromEntries(Object.entries(from.margins).map(([side, at]) => [side, Math.round(at * parts) / parts])) as unknown as Margins
    const to = pageShape(size, large, {margins:own})
    assert.equal(to.lines, from.lines, size)
    for (const key of ['first', 'measure', 'inner', 'head', 'foot'] as const) near(to[key], from[key], .8)
  }
})

test('margins that leave no sensible page are refused', () => {
  const good = {top:72, bottom:72, inside:54, outside:54}
  assert.deepEqual(marginProblems('paperback', good), {})
  assert.deepEqual(marginProblems('paperback', {...good, top:10, outside:-4}), {top:{least:36}, outside:{least:18}})
  assert.deepEqual(marginProblems('paperback', {...good, inside:NaN}), {inside:{least:18}})
  // The larger of two gives way. When either is too much alone, both say so.
  assert.deepEqual(marginProblems('paperback', {...good, inside:200}), {inside:{most:396 - 180 - 54}})
  assert.deepEqual(marginProblems('paperback', {...good, inside:120, outside:120}), {inside:{most:96}})
  assert.deepEqual(marginProblems('paperback', {...good, top:1e9, bottom:Infinity}), {top:{most:360}, bottom:{most:360}})
  // Correcting what it says always gives a page.
  for (const size of names) for (const bad of [{...good, inside:1e4}, {...good, top:NaN, bottom:900}, {top:0, bottom:0, inside:0, outside:0}, {top:300, bottom:300, inside:300, outside:300}]) {
    let margins: Margins = bad
    for (let i = 0; i < 3; i++) for (const [side, limit] of Object.entries(marginProblems(size, margins))) margins = {...margins, [side]:'least' in limit ? limit.least : limit.most}
    assert.deepEqual(marginProblems(size, margins), {}, size)
  }
  // A layout that got past the window still makes the regular page.
  assert.deepEqual(pageShape('a5', false, {margins:{top:9999, bottom:0, inside:NaN, outside:-1}}), pageShape('a5'))
})

test('the running title and page number stay on the page and clear of the text', async () => {
  const long = 'The Exceedingly Long and Winding Account of Donaudampfschifffahrtsgesellschaft and Forty-One Panes '
  const table = '| ' + Array(9).fill('Column').join(' | ') + ' |\n|' + '---|'.repeat(9) + '\n| ' + Array(9).fill('cell text').join(' | ') + ' |'
  const hard = readBook({kind:'book', title:long.repeat(2), chapters:[
    {title:long.repeat(3), text:[prose(5), '> '.repeat(9) + 'A deep quote with several words.', table, '```\n' + 'code '.repeat(60) + '\n```'].join('\n\n')},
    {title:'Donaudampfschifffahrtsgesellschaftskapitänsmützenabzeichenverordnung', text:prose(20)},
    ...Array.from({length:12}, (_, i) => ({title:'Night ' + i, text:'One.'}))]})
  for (const size of ['pocket', 'letter'] as const) for (const large of [false, true]) for (const spacing of [undefined, 2] as const) {
    const {width, height} = sizes[size], w = width - 198, h = height - 252
    for (const margins of ['narrow', {top:36, bottom:36, inside:18, outside:18}, {top:h, bottom:36, inside:w, outside:18}, {top:36, bottom:h, inside:18, outside:w}] as const) {
      const layout: PageLayout = {margins, spacing, facing:size === 'letter', chapters:true}, shape = pageShape(size, large, layout), {pages} = await make(hard, size, layout, large)
      assert.ok(pages.length < 200)
      let numbers = 0
      for (const [i, {lines}] of pages.entries()) {
        for (const line of lines) assert.ok(line.y >= 18 && line.y <= height - 18 && line.x >= 0 && line.x < width - 9, `${size} page ${i + 1}: ${line.text} at ${line.x}, ${line.y}`)
        const folio = lines.find(l => /^(?:\d+|[ivx]+)$/.test(l.text) && Math.abs(l.y - (shape.first - (shape.lines - 1) * shape.grid - shape.foot)) < .01)
        if (!folio) continue
        numbers++
        const text = lines.filter(l => l !== folio)
        assert.ok(text.every(l => l.y - folio.y >= shape.size * 1.09), `${size} page ${i + 1} number`)
        const head = text.find(l => Math.abs(l.y - shape.first - shape.head) < .01)
        if (head) assert.ok(text.every(l => l === head || head.y - l.y >= shape.size * 1.2), `${size} page ${i + 1} title`)
      }
      assert.ok(numbers > 14)
    }
  }
})

test('left and right pages can be turned on or off for any size', async () => {
  for (const size of ['paperback', 'letter'] as const) {
    const on = await make(novel, size, {facing:true}), off = await make(novel, size, {facing:false})
    const left = (page: typeof on.pages[number]) => Math.min(...page.lines.filter(l => l.text.length > 45).map(l => l.x))
    const {margins, width} = pageShape(size, false, {facing:true})
    assert.match(on.raw, /\/PageLayout\/TwoPageRight/)
    assert.equal(on.pages[1]!.text, '')
    // The text starts on the fifth page of the file, which is on the right.
    assert.equal(on.pages[4]!.lines.at(-1)!.text, '1')
    near(left(on.pages[4]!), margins.inside, 6)
    near(left(on.pages[5]!), margins.outside, 6)
    assert.ok(margins.inside > margins.outside + 5 && margins.inside + margins.outside < width)

    assert.match(off.raw, /\/PageLayout\/OneColumn/)
    assert.ok(off.pages.every(page => page.lines.length), 'no blank pages')
    assert.equal(off.pages[2]!.lines.at(-1)!.text, '1')
    near(left(off.pages[2]!), left(off.pages[3]!), 6)
  }
  // Pages that are all alike can still have two different sides.
  const {pages} = await make(novel, 'a4', {margins:{top:72, bottom:72, inside:120, outside:60}})
  for (const page of pages.slice(2, 6)) assert.ok(Math.min(...page.lines.map(l => l.x)) > 113)
  // In a right-to-left book page 1 is on the left, so its spine is too.
  const right = {top:72, bottom:72, inside:110, outside:40}, hebrew = await make(samples.rightward!, 'paperback', {margins:right})
  const edges = hebrew.pages.slice(4, 6).map(page => Math.min(...page.lines.filter(l => l.x < 200).map(l => l.x)))
  assert.ok(edges[0]! < 110 && edges[1]! >= 109, edges.join())
})

test('chapters can start on a right-hand page, and lines can be spaced out', async () => {
  const starts = (pages: {text: string}[]) => ['Forty-One Panes', 'The Boiler', 'Nobody’s Bench', 'Notes'].map(name =>
    pages.findIndex((page, i) => i > 2 && page.text.split('\n').slice(0, 2).includes(name)))
  const right = starts((await make(novel, 'paperback', {chapters:true})).pages)
  assert.ok(right.every(at => at >= 4 && at % 2 === 0), right.join())
  const {pages} = await make(novel, 'paperback', {chapters:true, spacing:1.5})
  assert.ok(starts(pages).every(at => at >= 4 && at % 2 === 0))
  // Without right-hand pages there is nothing to start on.
  assert.deepEqual(starts((await make(novel, 'paperback', {chapters:true, facing:false})).pages), starts((await make(novel, 'paperback', {facing:false})).pages))
  for (const spacing of [1.5, 2] as const) {
    const {lead, grid, depth, lines} = pageShape('letter', false, {spacing}), {pages} = await make(novel, 'letter', {spacing})
    const ys = pages[3]!.lines.slice(0, 8).map(l => l.y)
    near(Math.min(...ys.slice(1).map((y, i) => ys[i]! - y)), 16.6 * spacing)
    assert.ok((depth - 1) * lead <= (lines - 1) * grid && depth * lead > (lines - 1) * grid)
    assert.equal(pages[2]!.lines.at(-1)!.y, (await make(novel, 'letter')).pages[2]!.lines.at(-1)!.y, 'the page number stays where it was')
  }
})

test('a page number keeps a quarter of an inch from the edge of a paperback', () => {
  // Its digits hang about a fifth of their size below the line.
  for (const size of names.filter(name => sizes[name].bound)) for (const large of [false, true]) for (let bottom = 36; bottom < 60; bottom++) {
    const {first, lines, grid, foot, size:text} = pageShape(size, large, {margins:{top:36, bottom, inside:40, outside:40}})
    assert.ok(first - (lines - 1) * grid - foot - text * .19 > 17.4, `${size} ${bottom}`)
  }
})

test('a story or a single chapter never gets a blank page', async () => {
  const text = 'One pane.[^a]\n\n[^a]: Counted twice.', chapters = [{title:'Panes', text}, {title:'Boiler', text:'Cold.'}]
  for (const book of [readBook({kind:'story', title:'Slow Sheep', chapters:[{title:'', text}]}), readBook({kind:'book', title:'The Glass Orchard', chapters}, 0)]) {
    const {pages} = await make(book, 'paperback', {chapters:true})
    assert.equal(pages.length, 2, book.kind)
    assert.ok(pages.every(page => page.lines.length))
  }
})

test('the title page stays inside unusual margins', async () => {
  const usual = (await make(novel, 'letter')).pages[0]!.lines[0]!
  for (const [size, margins] of [['letter', {top:72, bottom:480, inside:72, outside:72}], ['letter', {top:480, bottom:72, inside:72, outside:72}], ['pocket', {top:300, bottom:36, inside:40, outside:40}]] as const) {
    const {first, lines, grid} = pageShape(size, false, {margins}), [title, author] = (await make(novel, size, {margins})).pages[0]!.lines
    assert.ok(title!.y <= first + .01 && author!.y >= first - (lines - 1) * grid, `${size} ${title!.y} ${author!.y}`)
    if (size === 'letter') near(title!.x, usual.x)
  }
})

test('a long word in the contents ends in an ellipsis', async () => {
  const title = 'Donaudampfschifffahrtsgesellschaftskapitänsmützenabzeichenverordnung'
  const book = readBook({kind:'book', title:'Das Glashaus', chapters:[{title, text:'Eins.'}, {title:'Der Kessel', text:'Zwei.'}]})
  for (const margins of [undefined, 'wide'] as const)
    assert.match((await make(book, 'paperback', {margins})).pages[2]!.text, /^Donaudampf\p{L}+…$/mu)
})

test('damaged choices are left out', () => {
  const own = {top:72, bottom:72, inside:54, outside:54}
  assert.deepEqual(readLayout({margins:'wide', facing:false, spacing:2, chapters:true}, 'paperback'), {margins:'wide', facing:false, spacing:2, chapters:true})
  assert.deepEqual(readLayout({margins:{...own, extra:1}}, 'a5'), {margins:own})
  for (const kept of [undefined, null, 7, 'narrow', [], {margins:'huge', facing:'no', spacing:900, chapters:1}, {margins:{top:72}}, {margins:{...own, top:'72'}},
    {margins:{...own, inside:null}}, {margins:{...own, inside:1e300}}, {margins:[1, 2, 3, 4]}, {spacing:'2'}])
    assert.deepEqual(readLayout(kept, 'paperback'), {}, JSON.stringify(kept))
})
