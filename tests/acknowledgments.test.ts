import assert from 'node:assert/strict'
import {globSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {brotliDecompressSync} from 'node:zlib'
import './dom.mjs'

const root = fileURLToPath(new URL('../public/', import.meta.url)), read = (path: string) => readFile(root + path, 'utf8')
const all = globSync([root + '{fonts,hyphen,licenses}/**/*.*']).map(path => path.slice(root.length))
document.body.innerHTML = '<dialog id="modal"></dialog>'
const {parts, reflow} = await import('../src/acknowledgments.ts'), listed = Object.values(parts).flat()

// The names a WOFF2 file gives itself. Its tables are one compressed block.
async function names(path: string) {
  const file = await readFile(root + path), tags = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca']
  const view = new DataView(file.buffer, file.byteOffset, file.length)
  let at = 48, from = 0
  const number = () => { for (let value = 0;;) { const byte = file[at++] ?? 0; value = value * 128 + (byte & 127); if (byte < 128) return value } }
  const sizes = Array.from({length:view.getUint16(12)}, () => {
    const flags = file[at++] ?? 0, tag = tags[flags & 63] ?? ''
    if ((flags & 63) === 63) at += 4
    const size = number(), changed = tag === 'glyf' || tag === 'loca' ? flags < 64 : flags > 63
    return {tag, size:changed ? number() : size}
  })
  const data = brotliDecompressSync(file.subarray(at, at + view.getUint32(20)))
  for (const {tag, size} of sizes) {
    if (tag === 'name') {
      const table = data.slice(from, from + size), word = (i: number) => (table[i] ?? 0) * 256 + (table[i + 1] ?? 0), text = word(4)
      return new Map(Array.from({length:word(2)}, (_, i) => {
        const row = 6 + i * 12, start = text + word(row + 10)
        return [word(row + 6), new TextDecoder('utf-16be').decode(table.slice(start, start + word(row + 8)))] as const
      }))
    }
    from += size
  }
  return new Map<number, string>()
}

test('every font, library and hyphenation list is acknowledged', async () => {
  assert.deepEqual(listed.map(part => part.file).sort(), all.filter(path => path.endsWith('LICENSE.txt')).sort())
  for (const {file, name} of listed) assert.ok(reflow(await read(file)).length > 700, name)
  // One license for each kind of font in a folder, named like its files.
  for (const font of all.filter(path => /\.(woff2?|otf|ttf)$/.test(path)))
    assert.ok(listed.some(({file}) => font.startsWith(file.replace(/-LICENSE\.txt$/, ''))), font)
  const {dependencies = {}, devDependencies} = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  for (const name of ['marked', 'dompurify', 'entities']) assert.ok(devDependencies[name] && listed.some(part => part.name.toLowerCase() === name), name)
  assert.deepEqual(Object.keys(dependencies), [])
  const hyphens = await read('hyphen/LICENSE.txt')
  for (const list of all.filter(path => /^hyphen\/[a-z-]+\.txt$/.test(path))) assert.ok(hyphens.includes('======== ' + list.slice(7) + ' '), list)
})

test('the license texts say whose work it is and what was changed', async () => {
  assert.match(await read('fonts/source-serif-4-LICENSE.txt'), /^© 2014 - 2021 Adobe .*Reserved Font Name ‘Source’/)
  const hyphens = await read('hyphen/LICENSE.txt'), top = hyphens.slice(0, hyphens.indexOf('========'))
  assert.doesNotMatch(top, /unmodified/)
  for (const code of ['nl', 'sv', 'ru', 'uk', 'el']) assert.ok(top.includes(`(${code})`), code)
  assert.match(top, /What was changed.*github\.com\/hyphenation\/tex-hyphen/s)
  // Their license is quoted whole, so it can be read without a connection.
  assert.match(hyphens, /\nLPPL Version 1\.3c .*\nCONDITIONS ON DISTRIBUTION AND MODIFICATION\n.*\nNO WARRANTY\n/s)
})

test('every license is there from its first words to its last', async () => {
  const mit = /Permission is hereby granted, free of charge.*? shall be included in all copies or substantial portions.*?WITHOUT WARRANTY OF ANY KIND.*?DEALINGS IN THE SOFTWARE\./i
  const bsd = /Redistribution and use in source and binary forms.*?THE COPYRIGHT HOLDERS AND CONTRIBUTORS.*?EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE\./i
  const whole = {
    'SIL Open Font License 1.1': [/ PREAMBLE .* DEFINITIONS .* PERMISSION & CONDITIONS .* 5\) .* TERMINATION .* DISCLAIMER .*OTHER DEALINGS IN THE FONT SOFTWARE\.$/],
    'ISC and MIT licenses': [/Permission to use, copy, modify, and\/or distribute.*PERFORMANCE OF THIS SOFTWARE\./, mit],
    'MIT License': [mit, bsd], // The second is for the original Markdown.
    'Apache License 2.0 or Mozilla Public License 2.0': [/ 1\. Definitions\. .* 9\. .* END OF TERMS AND CONDITIONS /, / Mozilla Public License Version 2\.0 .* 10\.4\. .* Exhibit A .* Exhibit B .*Public License, v\. 2\.0\.$/],
    'BSD 2-Clause License': [bsd],
  }
  const flat = async (file: string) => (await read(file)).replace(/\s+/g, ' ').trim()
  for (const {name, license, file} of listed) {
    if (file === 'hyphen/LICENSE.txt') continue
    const found = Object.entries(whole).find(([label]) => label === license)?.[1]
    assert.ok(found, license)
    for (const text of found) assert.match(await flat(file), text, name)
  }
  const languages = (await flat('hyphen/LICENSE.txt')).split(/======== (?=[\w-]+\.txt |The LaTeX Project Public License, for)/).slice(1), latex = languages.pop() ?? ''
  assert.equal(languages.length, 15)
  for (const part of languages) {
    const code = part.slice(0, part.indexOf('.')), short = {'en-us':'notice and this notice are preserved.', fi:'Patterns may be freely distributed'}[code]
    if (short) assert.ok(part.includes(short), code)
    else if (['nl', 'sv', 'ru', 'uk', 'el'].includes(code)) assert.match(part, /name: LPPL/, code)
    else assert.match(part, code === 'pt' ? bsd : mit, code)
  }
  assert.match(latex, /LPPL Version 1\.3c 2008-05-04 .* PREAMBLE .* 12\. .* NO WARRANTY .* MAINTENANCE OF THE WORK .* files comprise the Work\.$/)
})

test('a changed font doesn’t keep a reserved name', async () => {
  const fonts = all.filter(path => path.endsWith('.woff2'))
  assert.equal(fonts.length, 8)
  for (const font of fonts) {
    const own = await names(font), reserved = /Reserved Font Name ["‘](\w+)/.exec(own.get(0) ?? '')?.[1]
    assert.equal(!!reserved, !font.includes('dm-sans'), font)
    if (reserved) for (const id of [1, 3, 4, 6]) assert.ok(own.get(id)?.includes('Wordhoard') && !own.get(id)?.includes(reserved), font + ' ' + own.get(id))
  }
})

test('lines wrapped for a wide window are joined, lists are not', () => {
  const long = 'Redistributions of source code must keep the notice above, and'
  assert.equal(reflow(`${long}\n   this list.\n\nTitle\nNext\n`), `${long} this list.\n\nTitle\nNext`)
  assert.equal(reflow(`One\n\n\n${'-'.repeat(60)}\nTWO\n${'-'.repeat(60)}\n\nThree`), 'One\n\nTWO\n\nThree')
  assert.equal(reflow(`${long}\n- one\n* two`), `${long}\n- one\n* two`)
})
