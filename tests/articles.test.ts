import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'

document.body.innerHTML = '<dialog id="modal"></dialog>'
Object.assign(globalThis, {matchMedia:() => ({matches:true})})
const {formatOf, isArticle, isWhole, lookOf, oldLook, ownIcon} = await import('../src/articles.ts')
const {projectIcon, standardIcon} = await import('../src/project-look.ts')
const {chooseIcon} = await import('../src/icon-picker.ts')
const {choices, notForStore} = await import('../src/icon-search.ts')
const {formatName, scenes, textName, unitOf, unitTitle} = await import('../src/scenes.ts')
const {laterDrawings, sharedDrawings} = await import('../src/icon-names.ts')

test('an article is a book with the marker in its icon', () => {
  for (const [kind, icon, article] of [['book', 'article', true], ['book', 'article-feather', true], ['book', 'article-', true], ['book', undefined, false],
    ['book', 'articles', false], ['book', 'articled-clerk', false], ['book', 'news-article', false], ['story', 'article', false], ['script', 'article-feather', false]] as const) {
    const look = {kind, icon}
    assert.equal(isArticle(look), article, `${kind} ${icon}`)
    assert.equal(formatOf(look), article ? 'article' : kind)
  }
  assert.ok(isWhole({kind:'book', icon:'article', chapters:[{title:''}]}))
  assert.ok(!isWhole({kind:'book', icon:'article', chapters:[{title:'The Storm'}]}))
  assert.ok(!isWhole({kind:'book', icon:'article', chapters:[{title:''}, {title:''}]}))
  assert.ok(!isWhole({kind:'book', chapters:[{title:''}]}))
  // No drawing may ever have a name that reads as the marker.
  for (const name of [...sharedDrawings, ...laterDrawings]) assert.ok(!isArticle({kind:'book', icon:name}), name)
})

test('the chosen icon survives beside the marker, in every direction', () => {
  for (const {name} of choices) {
    const look = lookOf('article', name)
    assert.deepEqual(look, {kind:'book', icon:'article-' + name})
    assert.equal(ownIcon(look), name)
    assert.equal(projectIcon(look), name)
    for (const format of ['story', 'book', 'script'] as const) {
      assert.deepEqual(lookOf(format, look.icon), {kind:format, icon:name})
      assert.deepEqual(lookOf('article', lookOf(format, look.icon).icon), look)
    }
  }
  assert.deepEqual(lookOf('article'), {kind:'book', icon:'article'})
  assert.deepEqual(lookOf('article', 'article'), {kind:'book', icon:'article'})
  assert.deepEqual(lookOf('book', 'article'), {kind:'book'})
  // A later version may know longer names. The marker matters more than the icon.
  assert.deepEqual(lookOf('article', 'a'.repeat(32)).icon?.length, 40)
  assert.deepEqual(lookOf('article', 'a'.repeat(33)), {kind:'book', icon:'article'})
})

test('an unknown or missing icon shows the standard one of the format', () => {
  assert.equal(standardIcon({kind:'book', icon:'article'}), 'newspaper')
  for (const icon of ['article', 'article-', 'article-a-newer-icon', 'article-article']) assert.equal(projectIcon({kind:'book', icon}), 'newspaper')
  // Two devices changed the format and the icon of a project at the same time.
  assert.equal(projectIcon({kind:'story', icon:'article-feather'}), 'feather')
  assert.equal(projectIcon({kind:'story', icon:'article'}), 'file-text')
  assert.equal(projectIcon({kind:'book', icon:'articles'}), 'book')
  for (const name of notForStore) assert.equal(projectIcon({kind:'book', icon:'article-' + name}), name)
})

test('an old version brings its icon but not its format', () => {
  const article = {kind:'book', icon:'article-feather'} as const, book = {kind:'book', icon:'sheep'} as const
  assert.deepEqual(oldLook(article, {icon:'cat', sceneBreak:'⁂'}), {icon:'article-cat', sceneBreak:'⁂'})
  assert.deepEqual(oldLook(article, {}), {})
  assert.deepEqual(oldLook(article, {icon:'article'}), {}, 'as with a book, no icon changes nothing')
  assert.deepEqual(oldLook(article, {icon:'article-cat'}), {icon:'article-cat'})
  assert.deepEqual(oldLook(book, {icon:'article-cat'}), {icon:'cat'})
  assert.deepEqual(oldLook(book, {icon:'article'}), {})
  assert.deepEqual(oldLook({kind:'story'}, {icon:'cat'}), {icon:'cat'})
})

test('the words for an article', () => {
  const article = {kind:'book', icon:'article', chapters:[{title:''}]} as const
  assert.deepEqual([formatName(article), unitOf(article), unitTitle(article), textName(article)], ['Article', 'section', 'Section', 'article'])
  assert.equal(textName({...article, chapters:[{title:'The Storm'}]}), 'section')
  assert.deepEqual([formatName({kind:'book'}), textName({kind:'book', chapters:[{title:''}]})], ['Book', 'chapter'])
  assert.deepEqual(scenes('', undefined, false, 'Section'), [{start:0, title:'Section 1', words:0}])
  assert.deepEqual(scenes('One.\n\n---\n', undefined, false, 'Section').map(s => s.title), ['One.', 'Section 2'])
})

test('the icon window marks the icon of an article', () => {
  const pressed = () => [...document.querySelectorAll<HTMLElement>('#icon-list [aria-pressed=true]')].map(b => b.dataset.icon)
  for (const [icon, chosen] of [['article', ''], ['article-sheep', 'sheep'], ['article-a-newer-icon', '']] as const) {
    chooseIcon({kind:'book', icon} as Parameters<typeof chooseIcon>[0])
    assert.deepEqual(pressed(), [chosen])
    assert.match(document.querySelector('#icon-list button')?.innerHTML ?? '', /#newspaper"/)
  }
})
