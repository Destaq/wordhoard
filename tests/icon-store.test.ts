import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'

Object.assign(globalThis, {matchMedia:() => ({matches:true})})
Object.assign(window, {wordhoardHost:{platform:'ios', idiom:'phone', can:{}}})
document.body.innerHTML = '<dialog id="modal"></dialog>'
const {choices, combine, findIcons, notForStore, vocabulary} = await import('../src/icon-search.ts')
const {knownIcon, projectIcon} = await import('../src/project-look.ts')
const {chooseIcon} = await import('../src/icon-picker.ts')

test('the iPhone and iPad app offers no weapon, drink or drug', () => {
  assert.ok(choices.length > 300)
  const offered = new Set(choices.map(c => c.name))
  assert.deepEqual([...notForStore].filter(name => offered.has(name)), [])
  for (const word of ['sword', 'knife', 'bomb', 'sniper', 'beer', 'wine', 'cocktail', 'cigarette', 'syringe', 'heroin'])
    assert.deepEqual(combine(findIcons(word), null).filter(name => notForStore.has(name)), [], word)
  assert.ok(!vocabulary.includes('cigarette'))
  assert.ok(combine(findIcons('knight'), null).includes('shield'))
})

test('a manuscript that already has one keeps it', () => {
  // A wrong name in the list would leave an icon in the window.
  for (const name of notForStore) assert.ok(knownIcon(name), name)
  assert.equal(projectIcon({kind:'book', icon:'sword'}), 'sword')
  chooseIcon({kind:'book', icon:'sword'} as Parameters<typeof chooseIcon>[0])
  const tiles = [...document.querySelectorAll<HTMLButtonElement>('#icon-list button')]
  assert.equal(tiles.length, choices.length + 1)
  assert.ok(!tiles.some(tile => tile.dataset.icon === 'sword' || tile.getAttribute('aria-pressed') === 'true'))
  assert.equal(tiles[0]?.tabIndex, 0)
})
