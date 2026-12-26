import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { EPIGRAPHS } from '../src/flow/epigraphs.ts'
import { PROMPTS } from '../src/prompts.ts'

const rows = (await readFile(new URL('../docs/epigraphs.md', import.meta.url), 'utf8')).split('\n')
  .filter(line => line.startsWith('| ')).slice(1).map(line => line.slice(2, -2).split(' | '))

test('epigraphs are complete, different and short', () => {
  assert.equal(EPIGRAPHS.length, 67)
  assert.equal(new Set(EPIGRAPHS.map(e => e.text)).size, EPIGRAPHS.length)
  for (const {text, author, work} of EPIGRAPHS) {
    assert.ok(author.trim() && work.trim(), text)
    assert.ok(text.length <= 250, text)
    // They're shown between “ and ”, so quotations inside need ‘ and ’.
    assert.doesNotMatch(text + author + work, /["'“”]|\s{2}|^\s|\s$/, text)
  }
})

test('docs/epigraphs.md says where every epigraph comes from', () => {
  assert.deepEqual(rows.map(([text]) => text), EPIGRAPHS.map(e => e.text))
  for (const [index, [text, author, place, year, translator, address]] of rows.entries()) {
    const epigraph = EPIGRAPHS[index]
    assert.ok(epigraph && author?.startsWith(epigraph.author) && place?.startsWith(epigraph.work), text)
    assert.ok(translator, text)
    assert.match(address ?? '', /^<https:\/\/(www\.gutenberg\.org\/ebooks\/\d+|archive\.org\/details\/\w[\w-]+|en\.wikisource\.org\/wiki\/\S+)>$/, text)
    // Free in the United States, and wherever copyright lasts 80 years after death.
    assert.ok(Number(year) < 1931, text)
    const deaths = [...(author + ' ' + translator).matchAll(/died (\d{4})/g)].map(m => Number(m[1]))
    assert.ok(deaths.every(died => died < 1944), text)
    assert.ok(deaths.length || /century|BC|about/.test(author ?? ''), text)
  }
})

// Wordhoard is rated 4+ in the App Store, and these texts come with it.
test('epigraphs and prompts suit a 4+ rating', () => {
  const words = ('alcohol beer wine whisky whiskey vodka rum gin champagne brandy cocktail drunk hangover bartender pub ' +
    'cigarette cigarettes cigar cigars tobacco smoking smoker vape cocaine heroin opium marijuana ' +
    'gun guns pistol rifle shotgun bullet bullets sword dagger bomb grenade ammunition razor ' +
    'casino gamble gambling lottery raffle roulette poker bet bets betting ' +
    'blood bloody murder murdered murderer corpse slaughter slaughterhouse suicide torture ' +
    'sex sexy sexual naked nude damn hell bastard bitch shit fuck').split(' ')
  const unwanted = new RegExp('\\b(' + words.join('|') + ')\\b', 'i')
  for (const {text} of [...EPIGRAPHS, ...PROMPTS]) assert.doesNotMatch(text, unwanted, text)
})
