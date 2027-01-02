import assert from 'node:assert/strict'
import test from 'node:test'
import { formatOf, lookOf } from '../src/articles.ts'
import { badgeStats } from '../src/badges.ts'
import { movePage } from '../src/journal.ts'
import { manuscriptLink, movedTo, otherWords } from '../src/places.ts'
import { openingHeading } from '../src/scenes.ts'
import type { Backup, Project } from '../src/types.ts'
import { skip } from './sync-devices.ts'
import { pair, raise, settle, uuid, type Writer } from './sync-writer.ts'

const nine = '2027-01-09', ten = '2027-01-10', essay = '# On Rain\n\nIt rained for a week.\n\n---\n\nThen it stopped.'
const article = (id = uuid(50)): Project => ({ id, title: 'On Rain', ...lookOf('article'), archived: false, revision: 0, updatedAt: 0, chapters: [{ id: uuid(51), title: '', text: '' }] })
// What a device shows of its badges, the words of the month and the days.
async function shown(writer: Writer, today: string) {
  const { entries, projects, dayDrafts } = (await writer.device.send('GET', '/api/backup')).body as unknown as Backup
  const { badges, vocabulary } = badgeStats(entries, projects, today, dayDrafts)
  return { badges: badges.map(b => [b.key, b.value, b.earnedOn]), words: [...vocabulary], others: entries.map(otherWords) }
}
async function move(writer: Writer, day: string) {
  const { entry } = await writer.load(day), made = article(), link = manuscriptLink(made.title, made.id) ?? raise('link')
  movePage(entry, made, link, openingHeading(entry.text), writer.device.now)
  const reply = await writer.device.send('PUT', '/api/projects/' + made.id, { ...made, activity: entry, editedChapters: [uuid(51)], keepPrevious: true })
  assert.equal(reply.status, 200, JSON.stringify(reply.body))
  return link
}

test('a page that became an article arrives as both, and counts once', { skip }, async t => {
  for (const day of [ten, nine]) await t.test(day === ten ? 'today' : 'a day that is over', async t => {
    const { mac, phone } = await pair(t, async mac => {
      mac.device.move(day + 'T09:00:00Z')
      await mac.page(day, () => essay)
      mac.device.move(ten + 'T10:00:00Z')
      await mac.page(ten, text => text || 'Ten.')
    })
    const count = await mac.count(day), before = await shown(mac, ten), link = await move(mac, day)
    assert.equal(await mac.count(day), count)
    await settle(mac, phone)
    for (const writer of [mac, phone]) {
      assert.equal(await writer.text(day), link)
      assert.equal(await writer.count(day), count)
      const [made] = (await writer.everything()).projects
      assert.ok(made)
      assert.deepEqual([formatOf(made), made.chapters[0]?.text, made.written], ['article', essay.slice('# On Rain\n\n'.length), 8])
    }
    assert.deepEqual(await phone.notes(), [])
    const here = await shown(mac, ten)
    assert.deepEqual(await shown(phone, ten), here)
    assert.deepEqual(here.words, before.words)
    assert.ok(here.others.every(n => n === 0), 'the link says where the words went')
    // A day that was over keeps its badges too. Today's page became writing in a manuscript.
    const manuscripts = ['acorn', 'sapling', 'novella', 'mighty-oak', 'novel', 'epic', ...(day === ten ? ['first-draft'] : [])]
    const others = (list: typeof here.badges) => list.filter(([key]) => !manuscripts.includes(String(key)))
    assert.deepEqual(others(here.badges), others(before.badges))
  })
})

test('a page is only moved when nothing but the link is left', () => {
  const link = '[On \\[Rain\\]](wordhoard:manuscript/' + uuid(50) + ')', manuscripts = { [uuid(50)]: 8, [uuid(51)]: 3 }
  assert.equal(movedTo(link + '\n'), uuid(50))
  for (const text of ['', 'On Rain', 'See ' + link, link + ' and ' + link, link + '\n\nMore.']) assert.equal(movedTo(text), undefined, text)
  assert.equal(otherWords({ text: link, projectWords: 11, manuscripts }), 3)
  assert.equal(otherWords({ text: 'See ' + link, projectWords: 11, manuscripts }), 11)
})

test('nothing is lost when the page is written on elsewhere meanwhile', { skip }, async t => {
  const { mac, phone } = await pair(t, mac => mac.page(ten, () => essay))
  await move(mac, ten)
  await phone.page(ten, text => text + '\n\nAnd then it began again.')
  await settle(mac, phone)
  const { entries, projects } = await phone.everything(), all = entries.map(e => e.text).join('\n') + projects.map(p => p.chapters[0]?.text).join('\n')
  for (const line of ['It rained for a week.', 'Then it stopped.', 'And then it began again.']) assert.ok(all.includes(line), line)
  assert.equal(await phone.count(ten), 15)
})

test('a story becomes an article on one device while its icon changes on the other', { skip }, async t => {
  const { mac, phone } = await pair(t, mac => mac.book(ten, project => { Object.assign(project, { kind: 'story', icon: 'cat' }) }))
  await mac.chapter(ten, uuid(1), () => 'One.\n\n---\n\nTwo.')
  await settle(mac, phone)
  await mac.book(ten, project => { Object.assign(project, lookOf('article', project.icon)) })
  await phone.book(ten, project => { project.sceneBreak = 'blank' })
  await settle(mac, phone)
  const [made] = (await phone.everything()).projects
  assert.ok(made)
  assert.deepEqual([formatOf(made), made.icon, made.sceneBreak, made.chapters[0]?.text], ['article', 'article-cat', 'blank', 'One.\n\n---\n\nTwo.'])
  // And back. Only the format changes.
  await phone.book(ten, project => { const look = lookOf('story', project.icon); Object.assign(project, look) })
  await settle(mac, phone)
  assert.deepEqual((await mac.everything()).projects.map(p => [p.kind, p.icon, p.chapters.map(c => c.text)]), [['story', 'cat', ['One.\n\n---\n\nTwo.']]])
})
