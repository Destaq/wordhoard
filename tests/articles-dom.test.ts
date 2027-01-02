import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { formatOf } from '../src/articles.ts'
import { blankEntry, dailyCount, iso, recordEdit, recordImport, shift } from '../src/journal.ts'
import type { Entry, Project } from '../src/types.ts'
import { click, editor, get, openApp, tick } from './app-dom.ts'

const today = iso(), before = shift(today, -3)
const project = (title: string, text: string, more: Partial<Project> = {}): Project => ({id:crypto.randomUUID(), kind:'book', title, archived:false, revision:1,
  updatedAt:Date.UTC(2027, 0, 1, 12), chapters:[{id:crypto.randomUUID(), title:'', text, written:0}], ...more})
const essay = 'It rained for a week.\n\n---\n\n## Later\n\nIt stopped.'
const article = project('On Rain', essay, {icon:'article-feather'}), long = project('Seven Wet Days', 'rain '.repeat(805), {icon:'article'})
const empty = project('Untitled Essay', '', {icon:'article'}), book = project('The Crossing', 'She waited.'), story = project('Ferry', 'He left.\n\n***\n\nShe stayed.', {kind:'story'})
const titled = project('Gales', '', {icon:'article', chapters:[{id:crypto.randomUUID(), title:'The Storm', text:'It blew.'}]})
const parts = project('In Two Parts', 'One.', {icon:'article', chapters:[{id:crypto.randomUUID(), title:'', text:'One.\n\n---\n\nMore.'}, {id:crypto.randomUUID(), title:'', text:'Two.'}]})
function typed(date: string, text: string, title = ''): Entry {
  const entry = {...blankEntry(date), title, revision:1}
  recordEdit(entry, text, new Date(date + 'T10:00').getTime())
  return entry
}
const old = typed(before, '# A Wet Week\n\nIt rained for *days*.\n'), now = typed(today, 'Only this today.'), other = typed(shift(today, -4), 'Low cloud.', 'Cloud'), last = typed(shift(today, -6), 'Fog.', 'Fog')
const silent = {...blankEntry(shift(today, -5)), title:'Nothing but a title', revision:1}
recordImport(silent)


const changed = new Date(article.updatedAt).toLocaleDateString('en-GB', {month:'short', day:'numeric', year:'numeric'})
const menu = () => [...document.querySelectorAll('#modal .menu-list button')].map(el => el.textContent)
const row = (p: Project) => get(`#results .row[data-id="${p.id}"]`)
const small = (p: Project) => (row(p).querySelector('small')?.textContent ?? '').replaceAll('\u00a0', ' ')
const open = async (p: Project) => { await click('[data-go=library]'); row(p).click(); await tick(6) }
const words = () => document.body.textContent
const shown = (selector: string) => { const el = document.querySelector<HTMLElement>(selector); return !!el && !el.hidden }

test('articles on every screen', async t => {
  const {days, books, kept} = await openApp(t, [old, now, other, last, silent], [article, long, empty, book, story, parts, titled])

  await t.test('the Library says how long the reading takes', async () => {
    await click('[data-go=library]')
    assert.equal(small(article), 'Article · 1 min read · ' + changed)
    assert.equal(small(long), 'Article · 4 min read · ' + changed)
    assert.equal(small(empty), 'Article · ' + changed)
    assert.equal(small(parts), 'Article · 2 sections · ' + changed)
    assert.equal(small(book), 'Book · 1 chapter · ' + changed)
    const icons = [article, long].map(p => get(`.book-icon[data-id="${p.id}"]`).innerHTML)
    assert.match(icons[0] ?? '', /#feather"/)
    assert.match(icons[1] ?? '', /#newspaper"/)
  })

  await t.test('the page has a title and the text, with no chapters around it', async () => {
    await open(article)
    assert.equal(get('#main h1').textContent, 'On Rain')
    assert.equal(editor().value, essay)
    assert.equal(editor().getAttribute('aria-label'), 'On Rain article')
    assert.ok(get('.book').classList.contains('single'))
    assert.ok(!shown('.project-top [data-action=chapters]'))
    assert.equal(document.querySelector('.new-chapter'), null)
    assert.equal(get('.book section').getAttribute('aria-label'), 'On Rain')
    assert.deepEqual([...document.querySelectorAll('.project-top .ib')].map(b => b.getAttribute('aria-label')).filter(l => /stats|options/.test(l ?? '')), ['Article stats', 'Article options'])
    // The keys for a new chapter and the next one do nothing.
    const saves = books.size
    document.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', ctrlKey:true, bubbles:true, cancelable:true}))
    await tick(6)
    assert.equal(books.size, saves)
    assert.equal(document.querySelectorAll('.book section').length, 1)
  })

  await t.test('the outline lists its headings and breaks', async () => {
    await click('[data-action=outline]')
    const panel = get('#manuscript-outline')
    assert.deepEqual([...panel.querySelectorAll('h3')].map(h => h.firstChild?.textContent?.trim()), ['Sections'])
    assert.deepEqual([...panel.querySelectorAll('.scene-list span')].map(s => s.textContent), ['It rained for a week.', 'Later'])
    assert.equal(panel.querySelector('.outline-chapters'), null)
    await click('#manuscript-outline [data-action=outline]')
    await open(empty)
    await click('[data-action=outline]')
    assert.deepEqual([...document.querySelectorAll('.scene-list span')].map(s => s.textContent), ['Section 1'])
    await click('#manuscript-outline [data-action=outline]')
  })

  await t.test('the menus call it an article', async () => {
    await open(article)
    await click('#writer-more')
    assert.deepEqual(menu(), ['Find and replace', 'Search article', 'Reading mode', 'Version history', 'Export this article…'])
    await click('[data-action=close]')
    await click('[data-action=project-menu]')
    assert.deepEqual(menu(), ['Read article', 'Rename project', 'Choose icon', 'Section breaks', 'Craft stats', 'Export…', 'Archive project'])
    await click('#modal [data-action=scene-breaks]')
    assert.equal(get('#modal-heading').textContent, 'Section breaks')
    assert.doesNotMatch(get('#modal').textContent ?? '', /scene|chapter/i)
    await click('[data-action=close]')
  })

  await t.test('one with more sections shows them all', async () => {
    await open(parts)
    assert.equal(document.querySelectorAll('.book section').length, 2)
    assert.equal(get('.project-top [data-action=chapters] span').textContent, 'Section 1')
    assert.equal(get('.new-chapter').textContent, 'New section')
    await click('[data-action=outline]')
    assert.deepEqual([...document.querySelectorAll('#manuscript-outline h3')].map(h => h.firstChild?.textContent?.trim()), ['In this section', 'Sections'])
    await click('#manuscript-outline [data-action=outline]')
    await click('.project-top [data-action=chapters]')
    assert.deepEqual(menu(), ['Rename this section', 'Export this section…', 'Split at cursor', 'Turn breaks into sections', 'New section', 'Join with next section', 'Delete this section'])
    await click('[data-action=close]')
  })

  await t.test('a new icon and the standard one leave it an article', async () => {
    await click('[data-go=library]')
    for (const [icon, stored] of [['sheep', 'article-sheep'], ['', 'article'], ['feather', 'article-feather']] as const) {
      await click(`.book-icon[data-id="${article.id}"]`)
      await tick(6)
      await click(`#icon-list [data-icon="${icon}"]`)
      await tick(6)
      assert.equal(books.get(article.id)?.icon, stored)
    }
    await click(`.book-icon[data-id="${book.id}"]`)
    await tick(6)
    await click('#icon-list [data-icon=sheep]')
    await tick(6)
    assert.equal(books.get(book.id)?.icon, 'sheep')
  })

  const rename = async (p: Project) => {
    await click(`.book-row [data-action=manage][data-id="${p.id}"]`)
    await click('#modal [data-action=rename]')
  }
  const submit = async (form: string) => {
    get<HTMLFormElement>(form).dispatchEvent(new window.Event('submit', {bubbles:true, cancelable:true}) as unknown as Event)
    await tick(8)
  }

  await t.test('renaming a project with one text can change its format', async () => {
    const text = (p: Project) => books.get(p.id)?.chapters.map(c => c.text)
    for (const [value, kind, icon] of [['article', 'book', 'article-sheep'], ['story', 'story', 'sheep'], ['book', 'book', 'sheep']] as const) {
      await rename(book)
      assert.deepEqual([...document.querySelectorAll<HTMLInputElement>('#naming [name=kind]')].map(i => i.value), ['story', 'book', 'article'])
      get<HTMLInputElement>(`#naming [value=${value}]`).click()
      await submit('#naming')
      const saved = books.get(book.id)
      assert.deepEqual([saved?.kind, saved?.icon, text(book)], [kind, icon, ['She waited.']])
    }
    await rename(story)
    get<HTMLInputElement>('#naming [value=article]').click()
    await submit('#naming')
    assert.deepEqual([books.get(story.id)?.kind, books.get(story.id)?.icon, text(story)], ['book', 'article', ['He left.\n\n***\n\nShe stayed.']])
    await rename(parts)
    assert.equal(document.querySelector('#naming [name=kind]'), null)
    await click('[data-action=close]')
  })

  await t.test('the page follows a new format at once', async () => {
    await open(book)
    assert.ok(shown('.project-top [data-action=chapters]'))
    await click('#main h1 button')
    get<HTMLInputElement>('#naming [value=article]').click()
    await submit('#naming')
    assert.ok(!shown('.project-top [data-action=chapters]'))
    assert.equal(document.querySelector('.new-chapter'), null)
    assert.ok(shown('[aria-label="Article options"]'))
    assert.equal(editor().value, 'She waited.')
  })

  await t.test('a new project can be an article', async () => {
    await click('[data-go=library]')
    await click('[data-action=new]')
    assert.deepEqual([...document.querySelectorAll('#create .choose label')].map(l => l.textContent), ['Short story', 'Book', 'Script', 'Article'])
    get<HTMLInputElement>('#create #title').value = 'On Snow'
    get<HTMLInputElement>('#create [value=article]').click()
    await submit('#create')
    const made = [...books.values()].find(p => p.title === 'On Snow')
    assert.ok(made)
    assert.deepEqual([made.kind, made.icon, made.chapters.length, made.chapters[0]?.title], ['book', 'article', 1, ''])
    assert.ok(!shown('.project-top [data-action=chapters]'))
  })

  await t.test('it is exported, printed and imported again as one text', async () => {
    const create = URL.createObjectURL, press = window.HTMLAnchorElement.prototype.click, print = window.print
    let file = new Blob(), name = '', paper = ''
    URL.createObjectURL = value => { file = value as Blob; return 'blob:file' }
    window.HTMLAnchorElement.prototype.click = function(this: HTMLAnchorElement) { name = this.download }
    Object.assign(window, {print:() => { paper = get('#print-copy').innerHTML }})
    try {
      await open(article)
      await click('#writer-more')
      await click('#modal [data-action=export-one]')
      await tick(6)
      assert.deepEqual(menu(), ['PDF (.pdf)', 'Word (.docx)', 'E-book (.epub)', 'Markdown (.md)', 'Web page (.html)', 'Print…'])
      assert.equal(document.querySelector('#modal .hint'), null)
      await click('#modal [data-action=print]')
      assert.match(paper, /^<h1 dir="auto">On Rain<\/h1>\s*<p dir="auto">It rained for a week\.<\/p>[^]*<h2 dir="auto">Later<\/h2>/)
      assert.doesNotMatch(paper, /chapter|section/i)
      // Printing straight from the page looks the same.
      document.querySelector('#print-copy')?.remove()
      window.dispatchEvent(new window.Event('beforeprint'))
      assert.equal(get('#print-copy').textContent?.startsWith('On Rain'), true)
      window.dispatchEvent(new window.Event('afterprint'))

      await click('[data-action=project-menu]')
      await click('#modal [data-action=book-export]')
      await tick(6)
      await click('#export-md')
      assert.equal(name, 'On Rain.md')
      const source = await file.text()
      assert.equal(source, '# On Rain\n\n' + essay)

      const bring = async (kind: string, title: string, source: string, late = false) => {
        await click('[data-go=library]')
        await click('[data-action=new]')
        if (!late) get<HTMLInputElement>(`#create [value=${kind}]`).click()
        Object.defineProperty(get('#source'), 'files', {value:[new File([source], title + '.md')], configurable:true})
        get('#source').dispatchEvent(new window.Event('change', {bubbles:true}) as unknown as Event)
        await tick(8)
        if (late) get<HTMLInputElement>(`#create [value=${kind}]`).click()
        const shown = get<HTMLInputElement>('#create #title').value
        await submit('#create')
        await tick(8)
        const made = [...books.values()].at(-1)
        assert.ok(made)
        return {shown, made, texts:made.chapters.map(c => c.text)}
      }
      const back = await bring('article', 'renamed', source)
      assert.deepEqual([back.shown, back.made.title, formatOf(back.made), back.texts], ['On Rain', 'On Rain', 'article', [essay]])
      assert.match(get('#toast').textContent ?? '', /^Imported one article · /)
      // The file can come before the format.
      const later = await bring('article', 'renamed', source, true)
      assert.deepEqual([later.shown, later.texts], ['On Rain', [essay]])
      assert.equal((await bring('book', 'renamed', 'Rain.\n', true)).shown, 'renamed')
      // A draft with headings stays one text, and a manuscript's file loses its marks.
      assert.deepEqual((await bring('article', 'Notes', '## One\n\nRain.\n\n## Two\n\nSun.\n')).texts, ['## One\n\nRain.\n\n## Two\n\nSun.'])
      const {manuscript} = await import('../src/manuscript.ts')
      const novel = manuscript({kind:'book', title:'Novel', chapters:[{title:'One', text:'Rain.'}, {title:'Two', text:'Sun.'}]})
      assert.deepEqual((await bring('article', 'Novel', novel)).texts, ['## One\n\nRain.\n\n## Two\n\nSun.'])
      const tale = manuscript({kind:'story', title:'Tale', chapters:[{title:'', text:'Rain.'}, {title:'', text:'Sun.'}]})
      const [joined] = (await bring('article', 'Tale', tale)).texts
      assert.match(joined ?? '', /Rain\.[^]*Sun\./)
      assert.doesNotMatch(joined ?? '', /wordhoard/)
    } finally {
      URL.createObjectURL = create
      window.HTMLAnchorElement.prototype.click = press
      Object.assign(window, {print})
    }
  })

  await t.test('the switcher and the search of the Library name it once', async () => {
    await click('#mast [data-action=switch]')
    const rows = [...document.querySelectorAll('#switch-results button')].map(b => [b.querySelector('strong')?.textContent, b.querySelector('small')?.textContent])
    assert.ok(rows.some(([a, b]) => a === 'On Rain' && b === 'Article'), JSON.stringify(rows))
    await click('[data-action=close]')
  })

  await t.test('a title that its only chapter had stays in sight', async () => {
    await open(titled)
    assert.ok(shown('.project-top [data-action=chapters]'))
    await click('[data-go=library]')
    assert.equal(small(titled), 'Article · 1 min read · ' + changed)
    await click('#mast [data-action=switch]')
    const field = get<HTMLInputElement>('#modal input')
    field.value = 'Gales'
    field.dispatchEvent(new window.Event('input', {bubbles:true}) as unknown as Event)
    await tick()
    assert.deepEqual([...document.querySelectorAll('#switch-results button')].map(b => [b.querySelector('strong')?.textContent, b.querySelector('small')?.textContent]), [['The Storm', 'Gales'], ['Search your writing for “Gales”', undefined]])
    await click('[data-action=close]')
  })

  await t.test('its windows speak of sections', async () => {
    await open(titled)
    await click('.project-top [data-action=chapters]')
    await click('#modal [data-action=split-scenes]')
    await tick(6)
    assert.match(get('#change-status').textContent ?? '', /^Add a heading or a section break /)
    await click('[data-action=close]')
    await open(article)
    await click('#writer-more')
    await click('#modal [data-action=search-all]')
    const field = get<HTMLInputElement>('#all-query')
    field.value = 'it'
    field.dispatchEvent(new window.Event('input', {bubbles:true}) as unknown as Event)
    await tick(6)
    assert.match(get('#modal').textContent ?? '', /2 matches in 2 sections/)
    await click('[data-action=close]')
  })

  await t.test('a past day turns into an article and keeps a link and its count', async () => {
    const count = dailyCount(old)
    await click('[data-go=today]')
    await tick(6)
    await click(`.days [data-day="${before}"]`).catch(() => {})
    if (!document.querySelector('.past-info')) {
      await click('#mast [data-action=switch]')
      await click(`#switch-results [data-day="${before}"]`)
    }
    await tick(6)
    await click('#writer-more')
    assert.ok(menu().includes('Turn into an article'), String(menu()))
    await click('#modal [data-action=to-article]')
    assert.equal(get('#modal-heading').textContent, 'Turn into an article')
    assert.equal(get<HTMLInputElement>('#to-article #title').value, 'A Wet Week')
    await submit('#to-article')
    const made = [...books.values()].find(p => p.title === 'A Wet Week')
    assert.ok(made)
    assert.equal(formatOf(made), 'article')
    assert.equal(made.chapters[0]?.text, 'It rained for *days*.\n')
    const day = days.get(before)
    assert.equal(day?.text, `[A Wet Week](wordhoard:manuscript/${made.id})`)
    assert.equal(dailyCount(day), count)
    assert.ok(kept.includes(made.id))
    assert.equal(get('#main h1').textContent, 'A Wet Week')
    assert.match(words(), /Saved on this/)
    assert.doesNotMatch(words(), /Imported one/)

    // What was saved there on a later day is no draft of this one. The link is enough.
    const reply = globalThis.fetch, drafts = () => get('#past-drafts').textContent
    for (const [updatedAt, expected] of [[Date.now(), /^$/], [new Date(before + 'T12:00').getTime(), /A Wet Week/]] as const) {
      const draft = {date:before, projectId:made.id, chapterId:made.chapters[0]?.id, projectTitle:made.title, title:'', text:'It rained.', updatedAt}
      globalThis.fetch = async (url, init) => String(url).endsWith('/chapters') ? Response.json({chapters:[draft]}) : reply(url, init)
      try {
        await click('#mast [data-action=switch]')
        await click(`#switch-results [data-day="${before}"]`)
        await tick(6)
      } finally { globalThis.fetch = reply }
      assert.match(drafts() ?? '', expected)
      await click('[data-go=library]')
    }
  })

  await t.test('a page that changed meanwhile loses nothing', async () => {
    const {entries, pairsOf} = await import('../src/store.ts')
    await click('#mast [data-action=switch]')
    await click(`#switch-results [data-day="${other.date}"]`)
    await tick(6)
    await click('#writer-more')
    await click('#modal [data-action=to-article]')
    assert.equal(get<HTMLInputElement>('#to-article #title').value, 'Cloud')
    // Sync brings a longer page while the form is open. All of it moves.
    const longer = typed(other.date, 'Low cloud. Then sun.', 'Cloud')
    entries.set(other.date, {...longer, revision:2})
    await submit('#to-article')
    const made = [...books.values()].find(p => p.title === 'Cloud')
    assert.equal(made?.chapters[0]?.text, 'Low cloud. Then sun.')
    assert.deepEqual(pairsOf('day.' + other.date), [])
  })

  await t.test('today does too, and can be written on', async () => {
    await click('[data-go=today]')
    await tick(6)
    await click('#writer-more')
    await click('#modal [data-action=to-article]')
    assert.equal(get<HTMLInputElement>('#to-article #title').value, '')
    get<HTMLInputElement>('#to-article #title').value = 'Only today'
    await submit('#to-article')
    const made = [...books.values()].find(p => p.title === 'Only today')
    assert.equal(made?.chapters[0]?.text, 'Only this today.')
    assert.equal(dailyCount(days.get(today)), 3)
    await click('[data-go=today]')
    await tick(6)
    assert.match(editor().value, /^\[Only today\]\(wordhoard:manuscript\//)
    assert.equal(editor().querySelector('.url')?.textContent, '(article)')
  })

  await t.test('it is not offered on an empty page or while reading', async () => {
    await click('#writer-more')
    assert.ok(menu().includes('Turn into an article'))
    await click('#modal [data-action=reading]')
    await tick(6)
    await click('#writer-more')
    assert.ok(!menu().includes('Turn into an article'))
    await click('[data-action=close]')
    await click('#mast [data-action=switch]')
    await click(`#switch-results [data-day="${silent.date}"]`)
    await tick(6)
    await click('#writer-more')
    assert.ok(!menu().includes('Turn into an article'))
    await click('[data-action=close]')
  })

  await t.test('a page saved elsewhere at that moment is a conflict, as in any dialog', async () => {
    await click('#mast [data-action=switch]')
    await click(`#switch-results [data-day="${last.date}"]`)
    await tick(6)
    await click('#writer-more')
    await click('#modal [data-action=to-article]')
    const reply = globalThis.fetch, count = books.size, newer = {...typed(last.date, 'Fog. And then none.'), revision:5}
    globalThis.fetch = async (url, init) => init?.method === 'PUT' ? Response.json({project:null, entry:newer}, {status:409}) : reply(url, init)
    try { await submit('#to-article') } finally { globalThis.fetch = reply }
    assert.ok(get<HTMLDialogElement>('#modal').open)
    assert.match(get('#change-status').textContent ?? '', /version/i)
    assert.ok(document.querySelector('#change-status [data-action=draft]'))
    assert.deepEqual([books.size, days.get(last.date)?.text], [count, 'Fog.'])
  })
})
