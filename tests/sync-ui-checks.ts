// What the writer sees of sync, on the real page with a pretend store and a
// pretend app. sync-dom.test.ts runs it.
import assert from 'node:assert/strict'
import { argv, exit } from 'node:process'
import { hash } from '../src/hash.ts'
import { dailyCount, restoreChapters } from '../src/journal.ts'
import type { DeviceKind, Pair } from '../src/records.ts'
import { Desk } from './live-checks.ts'
import { LivePage, turn } from './live-page.ts'

type UI = typeof import('../src/sync-ui.ts')
type Store = typeof import('../src/store.ts')
const today = '2027-01-08', yesterday = '2027-01-07', book = '64f81d73-dff9-4442-8ab3-60913d25cb5d', second = 1000, minute = 60 * second, hour = 60 * minute
const id = (n: number) => `4a7b315f-70de-4b87-912d-${String(n).padStart(12, '0')}`
const good = (desk: Desk) => ({ enabled: true, state: 'idle', waiting: 0, ready: 0, held: {}, lastSent: desk.time - minute, lastReceived: desk.time - minute })
const counts = (days: number, books: number) => ({ days, books })
const first = { kind: 'first', cloud: counts(212, 2), here: counts(219, 2), together: counts(221, 3) }
const settings = async (desk: Desk) => { await desk.page.act('', { go: 'settings' }); await desk.wait(second) }
const text = (desk: Desk, selector: string) => desk.page.find(selector)?.textContent.replace(/\s+/g, ' ').trim() ?? ''
const button = (desk: Desk, area: string, label: string) => {
  const found = [...desk.page.document.querySelectorAll<HTMLElement>(area + ' button')].find(b => b.textContent.trim() === label)
  assert.ok(found, `${label} in ${text(desk, area)}`)
  return found
}
const press = (desk: Desk, area: string, label: string) => desk.page.click(button(desk, area, label))
const toggle = async (desk: Desk) => {
  const box = desk.page.find('#sync-on') as HTMLInputElement
  box.checked = !box.checked
  box.dispatchEvent(new desk.page.window.Event('change', { bubbles: true }))
  await desk.page.due()
}
const native = async (desk: Desk, status: Record<string, unknown>) => {
  desk.status = { ...desk.status, ...status }
  desk.page.native({ kind: 'sync', status: JSON.stringify({ ...desk.status, notes: desk.notes.length }) })
  await desk.page.due()
}
const night = 'The night train was late.', never = 'The train never came.'
const pairOf = (a: string, b: string): Pair => ({ id: id(90), a: hash(a), b: hash(b), second: { origins: [[0, b.length, 'typed', yesterday]] } })
function keepTwo(desk: Desk, name: string) {
  desk.pairs[name] = [pairOf(night, never)]
  desk.notes = [{ at: desk.time, note: { id: id(80), of: name, kind: 'pair', pair: id(90) } }]
}

const checks: Record<string, () => Promise<void>> = {
  async 'every state is said in plain words, with a way out'() {
    const desk = new Desk('iphone')
    desk.writeBook('One.', 'Two.')
    await desk.open()
    const ui = desk.page.part<UI>('sync-ui'), base = good(desk), name = 'chapter.' + id(1), { time } = desk, day = 24 * hour
    const states: [string, object, RegExp, string[]][] = [
      ['syncing', { waiting: 5 }, /^Syncing with iCloud\. 5 changes to go\.$/, []],
      ['offline', { waiting: 14 }, /can’t reach iCloud right now\. 14 changes are waiting to go to iCloud\. Your writing is saved on this iPhone\. Wordhoard keeps trying\.$/, []],
      ['waiting', { waiting: 1 }, /^1 change is waiting to go to iCloud\. It’s saved on this iPhone\.$/, []],
      ['signedOut', { waiting: 3 }, /paused.*saved on this iPhone/, ['Check again']],
      ['otherAccount', {}, /paused/, ['Check again', 'Use this account', 'Turn off sync']],
      ['otherPlace', {}, /paused/, ['Connect to the new place', 'Turn off sync']],
      ['otherLibrary', {}, /paused/, ['Combine again', 'Turn off sync']],
      ['zoneLost', {}, /paused/, ['Upload it again', 'Turn off sync']],
      ['full', { waiting: 3 }, /iCloud is full/, []],
      ['update', {}, /paused/, []],
      ['unsupported', {}, /paused/, ['Check again', 'Full backup', 'Turn off sync']],
      ['ask', { question: first }, /needs an answer/, ['Look at both']],
      ['ask', { question: { kind: 'deleted', name, title: '', words: 1912, from: 'ipad' } }, /needs an answer/, ['Delete here too', 'Keep it']],
      ['ask', { question: { kind: 'shortened', name, title: '', words: 300, from: 'iphone' } }, /needs an answer/, ['Remove here too', 'Keep the words']],
      ['ask', { question: { kind: 'clock', name: 'day.2027-12-24', date: '2027-12-24', from: 'mac' } }, /needs an answer/, ['Wait until that day', 'Add the page now']],
      ['refused', { held: { refused: 1 }, stopped: [{ name, why: 'refused' }] }, /^Everything else is up to date with iCloud/, []],
      ['idle', { held: { size: 1 }, stopped: [{ name, why: 'size' }] }, /^Everything else/, []],
      ['idle', { rejected: [name] }, /^Everything else/, []],
      ['idle', { held: { group: 40 } }, /^Everything else/, []],
      // One that comes in the evening is still tomorrow's.
      ['idle', { held: { group: 3, linked: 2 }, until: time + day }, /^Everything else/, []],
      ['idle', { held: { linked: 3 }, file: true, until: time + day }, /^Everything else/, []],
      ['idle', { held: { linked: 1 } }, /^Everything else/, []],
      ['idle', { held: { later: 1 } }, /^Everything else/, []],
      ['idle', { held: { later: 1, linked: 4 }, ahead: { date: '2027-01-09', from: 'iphone' } }, /^Everything else/, ['Start that page here']],
      ['idle', {}, /^Up to date with iCloud, \d\d?:\d\d/, []],
      ['idle', { lastSent: undefined, lastReceived: undefined }, /for the first time/, []],
      ['idle', { unsent: true }, /^Your latest words are saved on this iPhone and go to iCloud in a moment\.$/, []],
      ['idle', { ready: 3 }, /has arrived.*in a moment/, []],
      ['idle', { unsure: true }, /^Syncing with iCloud…$/, []],
      ['idle', { unsure: true, held: { later: 1 } }, /^Syncing with iCloud…$/, []],
      ['idle', { unsure: true, lastSent: undefined, lastReceived: undefined }, /for the first time/, []],
      ['waiting', {}, /^Wordhoard couldn’t check iCloud just now\. It keeps trying\.$/, []],
      ['waiting', { ready: 3 }, /has arrived.*in a moment/, []],
      ['waiting', { unsent: true, unsure: true, again: time }, /^Your latest words are saved on this iPhone\. Wordhoard couldn’t check iCloud just now\. It tries again at \S+/, []],
      // iCloud's own record about this journal can't be read.
      ['waiting', { waiting: 1, held: { damaged: 1 }, stopped: [{ name: 'library', why: 'damaged' }] }, /^1 change is waiting to go to iCloud\. It’s saved on this iPhone\.$/, []],
      ['waiting', { again: time }, /^Wordhoard couldn’t check iCloud just now\. It tries again at \S+/, []],
      ['waiting', { waiting: 2, again: time }, /^2 changes are waiting to go to iCloud/, []],
      ['something new', {}, /^Up to date/, []],
    ]
    for (const [state, more, line, labels] of states) {
      const status = ui.readStatus({ ...base, state, ...more })
      assert.ok(status)
      const cards = ui.cards(status), all = [ui.statusText(status), ...cards.flatMap(c => c.text)].join(' ')
      assert.match(ui.statusText(status), line)
      assert.deepEqual([...cards.flatMap(c => c.buttons ?? []).map(b => b.label)], labels, state)
      assert.doesNotMatch(all, /conflict|merge|record|server|zone|library|undefined|device token|NaN/i)
      if (/^(update|full|signedOut|otherAccount|otherPlace|otherLibrary|zoneLost|unsupported)$/.test(state)) assert.ok(cards.length, state)
    }
    const library = ui.cards(ui.readStatus({ ...base, state: 'waiting', stopped: [{ name: 'library', why: 'damaged' }] })!)
    assert.deepEqual([...library.map(card => [card.text.length, card.names])], [[2, undefined]], 'it isn’t a page or a manuscript')
    // Whatever waits is counted, and it says for what, and until when.
    const said = (more: object) => ui.cards(ui.readStatus({ ...base, ...more })!).flatMap(c => c.text).join(' '), by = ui.moment(time + day)
    assert.equal(said({ held: { group: 3, linked: 2 }, until: time + day }),
      `Another device is still sending a lot of writing. 5 items wait here until all of it has arrived. If the rest hasn’t come by ${by}, Wordhoard adds what is here, and removes nothing from your pages.`)
    assert.equal(said({ held: { linked: 3 }, file: true, until: time + day }),
      `3 items wait here, because iCloud and the file from your other device have different versions of the same page or chapter. Wordhoard adds what came from iCloud by ${by} at the latest, and removes nothing from your pages.`)
    assert.equal(said({ held: { later: 1, linked: 4 }, ahead: { date: '2027-01-09', from: 'iphone' } }),
      'Your other iPhone is already on Saturday, January 9th. That page waits here until the day begins. 4 more items from your other devices wait here too, because text may have moved between them and what hasn’t arrived or can’t be added yet.')
    for (const why of ['group', 'linked', 'later']) assert.ok(said({ held: { [why]: 1 } }), why)
    // Without iCloud nothing is added, and a time that has passed isn't promised.
    for (const more of [{ state: 'offline', until: time + day }, { state: 'zoneLost', until: time + day }, { until: time - 1 }])
      for (const held of [{ group: 3 }, { linked: 3 }]) for (const file of [undefined, true]) assert.doesNotMatch(said({ held, file, ...more }), /Wordhoard adds/)
    // What had arrived and is no longer in iCloud. Nobody sends the rest, and it isn't "safe in iCloud".
    assert.match(said({ state: 'zoneLost', ready: 1 }), /1 item from your other devices isn’t in your pages yet\. It’s saved on this iPhone, and Wordhoard keeps it when you upload your writing again\.$/)
    assert.match(said({ state: 'zoneLost', held: { group: 3, linked: 2 } }), /5 items from your other devices aren’t in your pages yet\. They’re saved on this iPhone, and Wordhoard keeps them when you upload your writing again\.$/)
    assert.match(said({ state: 'otherLibrary', held: { linked: 2 } }), /keeps them when you combine again\.$/)
    for (const state of ['zoneLost', 'otherLibrary']) {
      const all = said({ state, held: { refused: 1, group: 1, linked: 1 }, stopped: [{ name, why: 'refused' }] })
      assert.match(all, /Both are on this iPhone, and neither has changed\./)
      assert.doesNotMatch(all, /the other is in iCloud|still sending|tries again/)
    }
    assert.match(said({ held: { format: 1 } }), /^1 item waits here from a device with a newer Wordhoard\. Update Wordhoard on this iPhone, and it goes into your pages\.$/)
    assert.match(said({ state: 'ask', question: { kind: 'clock', name: 'day.2027-12-24', date: '2027-12-24', from: 'mac' } }), /The page is safe on this iPhone either way\./)
    const names = ui.cards(ui.readStatus({ ...base, rejected: [name] })!)[0]
    assert.equal(ui.named(names?.names?.[0]?.name ?? ''), '“Chapter 1” in “Rain”')
    assert.equal(ui.readStatus({ entries: [] }), undefined)
  },
  // Only in the Mac app from the App Store.
  async 'the downloaded app has the journal, and this one says so'() {
    const desk = new Desk('mac')
    desk.write(yesterday, 'Fog.')
    desk.app = order => order === 'enable' ? { failed: 'otherApp' } : {}
    await desk.open()
    await settings(desk)
    await toggle(desk)
    await press(desk, '#modal', 'Turn on sync')
    assert.match(text(desk, '#modal'), /The downloaded Wordhoard has this journal open\. Do this there, or quit it and try again here\. Sync is still off/)
    assert.equal((desk.page.find('#sync-on') as HTMLInputElement).checked, false)
    await press(desk, '#modal', 'Keep sync off')
    await native(desk, { ...good(desk), state: 'otherApp' })
    const line = 'The downloaded Wordhoard has this journal open, so this app leaves sync to it. When you quit it, this app takes over.'
    assert.equal(text(desk, '#sync .sync-status'), line)
    // The download may be in the background, where it sends nothing. What waits is counted, and it says when that goes.
    await native(desk, { ...good(desk), state: 'otherApp', waiting: 2 })
    assert.equal(text(desk, '#sync .sync-status'), 'The downloaded Wordhoard has this journal open, so this app leaves sync to it. 2 changes are waiting to go to iCloud. That app sends them the next time you switch to it. When you quit it, this app takes over.')
    await native(desk, { ...good(desk), state: 'otherApp', waiting: 1 })
    assert.match(text(desk, '#sync .sync-status'), /1 change is waiting to go to iCloud\. That app sends it the next time/)
    await native(desk, { ...good(desk), state: 'otherApp' })
    assert.equal(text(desk, '#sync .sync-status'), line)
    // A button would do nothing. Turning sync off still works.
    assert.equal(desk.page.find('[data-action="sync-now"]'), null)
    assert.equal((desk.page.find('#sync-on') as HTMLInputElement).checked, true)
    // It is no trouble, so no page says anything.
    await desk.page.act('', { go: 'write' })
    await desk.wait(3 * second)
    assert.equal(desk.page.find('#sync-line'), null)
    await settings(desk)
    await native(desk, { state: 'idle' })
    assert.match(text(desk, '#sync .sync-status'), /^Up to date with iCloud/)
    assert.ok(button(desk, '#sync', 'Sync now'))
  },
  async 'turning it on asks first, and again before anything is combined'() {
    const desk = new Desk('iphone')
    desk.write(yesterday, 'Fog.')
    desk.app = order => order === 'enable' ? { ...good(desk), state: 'ask', question: first } : order === 'now' ? { ...good(desk), question: undefined } : {}
    await desk.open()
    await settings(desk)
    assert.match(text(desk, '#sync'), /Nothing leaves this iPhone until you turn it on/)
    await toggle(desk)
    // The switch shows what is true.
    assert.equal((desk.page.find('#sync-on') as HTMLInputElement).checked, false)
    assert.match(text(desk, '#modal'), /saves a backup on this iPhone/)
    await press(desk, '#modal', 'Keep sync off')
    assert.deepEqual(desk.orders, [])
    await toggle(desk)
    await press(desk, '#modal', 'Turn on sync')
    assert.deepEqual(desk.orders, ['enable'])
    assert.match(text(desk, '#modal table'), /iCloud2122.*This iPhone2192.*Together2213/)
    assert.deepEqual(desk.answers, [])
    await press(desk, '#modal', 'Combine')
    assert.deepEqual(desk.answers, [{ first: 'combine' }])
    assert.deepEqual(desk.orders, ['enable', 'now'])
    // A dialog would keep the page from combining.
    assert.ok(!desk.page.dialog)
    assert.equal((desk.page.find('#sync-on') as HTMLInputElement).checked, true)
  },
  async '“Not now” turns it off again'() {
    const desk = new Desk()
    desk.app = order => order === 'enable' ? { ...good(desk), state: 'ask', question: first } : { enabled: false, state: 'off', question: undefined }
    await desk.open()
    await settings(desk)
    await toggle(desk)
    await press(desk, '#modal', 'Turn on sync')
    await press(desk, '#modal', 'Not now')
    assert.deepEqual([desk.orders, desk.answers], [['enable', 'disable'], []])
    assert.equal(desk.page.toast, 'Sync is off. Nothing was combined.')
    assert.match(text(desk, '#sync'), /Nothing leaves this Mac/)
  },
  async 'closing the question leaves it open, and nothing is decided'() {
    const desk = new Desk()
    desk.write(today, 'Rain.')
    desk.app = () => ({ ...good(desk), state: 'ask', question: first })
    await desk.open()
    await settings(desk)
    await toggle(desk)
    await press(desk, '#modal', 'Turn on sync')
    await desk.page.click('#modal [data-action=close]')
    assert.deepEqual(desk.answers, [])
    assert.match(text(desk, '#sync .sync-card'), /Nothing has been combined yet/)
    await desk.page.act('', { go: 'today' })
    assert.match(text(desk, '#sync-line'), /Nothing has been combined yet/)
    await press(desk, '#sync-line', 'Look at both')
    assert.match(text(desk, '#modal'), /Combine your writing/)
  },
  async 'what went wrong is said, and can be tried again'() {
    const desk = new Desk('ipad')
    let failed = 'offline'
    desk.app = () => failed ? { failed } : good(desk)
    await desk.open()
    await settings(desk)
    await toggle(desk)
    for (const [why, words] of [['offline', /couldn’t reach iCloud/], ['signedOut', /not signed in to iCloud on this iPad\. Open the Settings app and sign in to iCloud, then try again\./], ['full', /no space left/], ['backup', /couldn’t save a backup/],
      ['unsupported', /won’t work with Wordhoard/], ['else', /couldn’t do that just now/]] as const) {
      failed = why
      await press(desk, '#modal', why === 'offline' ? 'Turn on sync' : 'Try again')
      assert.match(text(desk, '#modal [role=alert]'), words)
      assert.match(text(desk, '#modal [role=alert]'), /still off, and nothing has changed/)
    }
    failed = ''
    await press(desk, '#modal', 'Try again')
    assert.ok(!desk.page.dialog)
    assert.match(desk.page.toast, /Sync is on/)
  },
  async 'he closes the window and writes while iCloud is read'() {
    const desk = new Desk()
    desk.write(today, 'Rain.')
    let answer = (_: Record<string, unknown>) => {}
    desk.app = () => new Promise(resolve => { answer = resolve })
    await desk.open()
    await settings(desk)
    await toggle(desk)
    await press(desk, '#modal', 'Turn on sync')
    assert.match(text(desk, '#change-status'), /You can close this window/)
    await desk.page.click('#modal [data-action=close]')
    await desk.page.act('', { go: 'today' })
    await desk.type(' And wind.', 5)
    const { editor } = desk
    answer({ ...good(desk), state: 'ask', question: first })
    for (let i = 0; i < 5; i++) await turn()
    await desk.wait(second)
    assert.ok(!desk.page.dialog)
    assert.ok(desk.page.document.activeElement === editor)
    assert.ok(!desk.page.find('#sync-line'))
    assert.match(desk.page.toast, /writing in iCloud too/)
    await desk.saved()
    assert.equal(desk.days.get(today)?.text, 'Rain. And wind.')
  },
  async 'no line comes or goes while someone is writing'() {
    const desk = new Desk()
    desk.write(today, 'Rain.')
    desk.status = good(desk)
    await desk.open()
    await desk.type(' And wind.', 5)
    const { editor } = desk, shown = () => !!desk.page.find('#sync-line')
    await native(desk, { state: 'zoneLost' })
    assert.ok(!shown())
    await desk.wait(10 * minute)
    await native(desk, { waiting: 2 })
    assert.ok(!shown(), 'the caret is still in the text')
    assert.deepEqual([editor.selectionStart, editor.value], [15, 'Rain. And wind.'])
    // He looks away.
    desk.page.leave()
    await desk.page.due()
    assert.match(text(desk, '#sync-line'), /no longer in iCloud.*this Mac is still here/)
    assert.ok(desk.page.editor === editor)
    desk.page.return()
    await native(desk, { state: 'idle', waiting: 0 })
    assert.ok(shown(), 'it stays put until he looks away')
    desk.page.leave()
    await desk.page.due()
    assert.ok(!shown())
    assert.deepEqual([editor.selectionStart, editor.value], [15, 'Rain. And wind.'])
  },
  async 'a line comes while the page is only being read'() {
    const desk = new Desk()
    desk.write(today, 'Rain.')
    desk.status = good(desk)
    await desk.open()
    await desk.type(' And wind.', 5)
    await desk.saved()
    await desk.page.act('reading')
    assert.ok(desk.editor.reading)
    await native(desk, { state: 'zoneLost' })
    assert.match(text(desk, '#sync-line'), /no longer in iCloud/)
    assert.equal(desk.editor.value, 'Rain. And wind.')
  },
  async 'someone who has looked isn’t told again for a day'() {
    const desk = new Desk('iphone')
    desk.write(today, 'Rain.')
    desk.status = { ...good(desk), state: 'otherAccount' }
    await desk.open()
    await press(desk, '#sync-line', 'Look')
    await desk.wait(second)
    assert.match(text(desk, '#sync .sync-card'), /different iCloud account is signed in on this iPhone\. Nothing has been sent to it/)
    await desk.page.act('', { go: 'today' })
    assert.ok(!desk.page.find('#sync-line'))
    desk.time += 25 * hour
    await desk.page.act('', { go: 'today' })
    assert.ok(desk.page.find('#sync-line'))
  },
  async 'changes that wait a whole day are mentioned, but not without a connection'() {
    const desk = new Desk('iphone'), ui = desk.page
    desk.write(today, 'Rain.')
    desk.status = { ...good(desk), waiting: 14 }
    await desk.open()
    await settings(desk)
    const line = async (more: object) => {
      desk.status = { ...desk.status, ...more }
      await native(desk, {})
      await ui.act('', { go: 'today' })
      return text(desk, '#sync-line')
    }
    assert.equal(await line({}), '')
    desk.time += 25 * hour
    assert.equal(await line({ state: 'offline' }), '')
    assert.equal(await line({ state: 'idle', lastReceived: desk.time - 24 * hour }), '')
    assert.match(await line({ lastReceived: desk.time }), /14 changes aren’t in iCloud yet\. They’re saved here\./)
    assert.equal(await line({ lastSent: desk.time - hour }), '')
    assert.equal(await line({ waiting: 0 }), '')
  },
  async 'choosing one of two versions is an ordinary edit'() {
    for (const [choice, left] of [['Keep the first', night], ['Keep the second', never], ['Keep both', night + '\n' + never]] as const) for (const day of [today, yesterday]) {
      const desk = new Desk(day === today ? 'mac' : 'iphone'), name = 'day.' + day
      desk.write(day, `Up at six.\n${night}\n${never}\nHome by ten.`)
      desk.status = good(desk)
      keepTwo(desk, name)
      await desk.open()
      if (day !== today) await desk.page.act('date', { day })
      assert.match(text(desk, '#sync-line'), /changed on two devices\. Both versions are here\./)
      await press(desk, '#sync-line', 'Compare')
      assert.deepEqual([...desk.page.document.querySelectorAll('#modal .sync-text')].map(el => el.textContent), [night, never])
      await press(desk, '#modal', choice)
      await desk.wait(5 * second)
      assert.ok(!desk.page.dialog, text(desk, '#modal'))
      assert.equal(desk.days.get(day)?.text, `Up at six.\n${left}\nHome by ten.`)
      assert.deepEqual(desk.pairs[name], [])
      assert.deepEqual(desk.notes, [])
      assert.ok(!desk.page.find('#sync-line'))
      const sent = desk.requests.filter(r => r.method === 'PUT' && r.path === '/api/entries/' + day).at(-1)
      // What was there stays in Version history.
      assert.equal((sent?.body as { keepPrevious?: boolean }).keepPrevious, true)
      await desk.saved()
    }
  },
  async 'and in a chapter, also one that isn’t open'() {
    const desk = new Desk(), name = 'chapter.' + id(2)
    desk.writeBook('One.', `${night}\n${never}`, 'Three.')
    desk.status = good(desk)
    keepTwo(desk, name)
    await desk.open(1)
    assert.match(text(desk, '#sync-line'), /in “Chapter 2” was changed/)
    await press(desk, '#sync-line', 'Compare')
    await press(desk, '#modal', 'Keep the second')
    await desk.wait(5 * second)
    assert.deepEqual(desk.chapters(), ['One.', never, 'Three.'])
    assert.ok(!desk.page.dialog, text(desk, '#modal'))
    assert.deepEqual([desk.pairs[name], desk.notes], [[], []])
    assert.equal(desk.editor.value, never)
    await desk.saved()
  },
  async 'a choice that can’t be saved leaves both versions'() {
    const desk = new Desk(), name = 'day.' + today
    desk.write(today, `${night}\n${never}`)
    desk.status = good(desk)
    keepTwo(desk, name)
    await desk.open()
    const { ask } = desk, page = desk.page.setup
    page.ask = async request => request.method === 'PUT' && request.path.startsWith('/api/entries/') ? { status: 500, body: { error: 'The disk is full.' } } : ask(request)
    await press(desk, '#sync-line', 'Compare')
    await press(desk, '#modal', 'Keep both')
    await desk.wait(second)
    assert.match(text(desk, '#modal'), /Couldn’t save/)
    assert.equal(desk.days.get(today)?.text, `${night}\n${never}`)
    page.ask = ask
    await press(desk, '#modal', 'Try again')
    await desk.wait(3 * second)
    assert.ok(!desk.page.dialog)
    assert.deepEqual(desk.pairs[name], [])
  },
  async 'a large deletion is his to decide'() {
    for (const [label, value] of [['Delete here too', 'take'], ['Keep it', 'keep']] as const) {
      const desk = new Desk('iphone'), name = 'chapter.' + id(2)
      desk.write(today, 'Rain.')
      desk.writeBook('One.', 'Two.')
      desk.status = { ...good(desk), state: 'ask', question: { kind: 'deleted', name, title: '', words: 1912, from: 'ipad' } }
      desk.app = () => ({ state: 'idle', question: undefined })
      await desk.open()
      assert.equal(text(desk, '#sync-line span'), '“Chapter 2” in “Rain” was deleted on your iPad. It’s still here.')
      await press(desk, '#sync-line', 'Look')
      assert.match(text(desk, '#modal'), /1,912 words/)
      await press(desk, '#modal', label)
      assert.deepEqual(desk.answers, [{ [name]: value }])
      assert.deepEqual(desk.orders, ['now'])
      assert.ok(!desk.page.dialog && !desk.page.find('#sync-line'))
      assert.equal(desk.chapters()?.length, 2)
    }
  },
  async 'a page from a wrong clock waits or comes in, now or later'() {
    const desk = new Desk(), date = '2027-12-24'
    desk.status = { ...good(desk), state: 'ask', question: { kind: 'clock', name: 'day.' + date, date, from: 'iphone' } }
    desk.app = () => ({ state: 'idle', question: undefined, later: date, held: { later: 1 } })
    await desk.open()
    await settings(desk)
    assert.match(text(desk, '#sync'), /Your iPhone sent a page dated Friday, December 24th, 2027/)
    await press(desk, '#sync', 'Wait until that day')
    await desk.wait(second)
    await press(desk, '#sync', 'Add it now')
    assert.deepEqual(desk.answers, [{ wait: date }, { bring: date }])
  },
  async 'another device is a day ahead'() {
    const desk = new Desk('mac')
    desk.write(today, 'Rain.')
    desk.status = { ...good(desk), ahead: { date: '2027-01-09', from: 'iphone' } }
    await desk.open()
    assert.equal(text(desk, '#sync-line span'), 'Your iPhone is already on Saturday, January 9th.')
    await press(desk, '#sync-line', 'Start that page here')
    assert.deepEqual([desk.answers, desk.orders], [[{ ahead: '2027-01-09' }], ['now']])
  },
  async 'text that sync replaced can be read, saved and put back'() {
    const desk = new Desk('mac')
    desk.write(yesterday, 'Fog all day.')
    desk.writeBook('One.', 'Two.')
    desk.status = good(desk)
    const kept = (text: string) => ({ text, origins: [[0, text.length, 'typed', yesterday]] })
    desk.copies = [{ id: id(70), name: 'day.' + yesterday, title: '', at: desk.time, reason: 'merge', body: { date: yesterday, goal: 750, ...kept('Fog, and then sun.') } },
      { id: id(71), name: 'chapter.' + id(5), title: 'The harbour', at: desk.time, reason: 'merge', body: { id: id(5), book, title: 'The harbour', gone: false, ...kept('Nobody came.') } },
      { id: id(72), name: 'book.' + book, title: 'Rain', at: desk.time, reason: 'merge', body: { id: book, title: 'Old rain' } }]
    await desk.open()
    const show = async (n: number) => {
      await settings(desk)
      await press(desk, '#sync', 'Text that sync replaced')
      const row = [...desk.page.document.querySelectorAll<HTMLElement>('#modal .row')][n]
      assert.ok(row)
      await desk.page.click(row)
    }
    await show(0)
    assert.equal(text(desk, '#modal .sync-text'), 'Fog, and then sun.')
    await press(desk, '#modal', 'Put it back')
    await desk.wait(3 * second)
    assert.equal(desk.days.get(yesterday)?.text, 'Fog, and then sun.')
    await show(1)
    await press(desk, '#modal', 'Put it back')
    await desk.wait(3 * second)
    assert.ok(!desk.page.dialog, text(desk, '#modal'))
    assert.deepEqual(desk.chapters(), ['One.', 'Two.', 'Nobody came.'])
    assert.equal(desk.editor.value, 'Nobody came.')
    await show(2)
    assert.match(text(desk, '#modal'), /The title was “Old rain” before/)
    assert.ok(!text(desk, '#modal').includes('Put it back'))
    await desk.saved()
  },
  async 'what sync replaces while Settings is open is offered there at once'() {
    const desk = new Desk('iphone')
    desk.write(yesterday, 'Fog all day.')
    desk.status = good(desk)
    await desk.open()
    await settings(desk)
    assert.doesNotMatch(text(desk, '#sync'), /Text that sync replaced/)
    desk.copies = [{ id: id(70), name: 'day.' + yesterday, title: '', at: desk.time, reason: 'merge', body: { date: yesterday, goal: 750, text: 'Fog.', origins: [[0, 4, 'typed', yesterday]] } }]
    await native(desk, { lastReceived: desk.time + second })
    assert.match(text(desk, '#sync'), /Text that sync replaced/)
  },
  async 'the list of changes empties, and forgets what is settled'() {
    const desk = new Desk()
    desk.write(today, 'Rain.')
    desk.writeBook('One.', 'Two.')
    desk.status = good(desk)
    // One version was deleted in the text already.
    desk.notes = [{ id: id(80), of: 'day.' + today, kind: 'pair', pair: id(90) }, { id: id(81), of: 'chapter.' + id(2), kind: 'returned' },
      { id: id(82), of: 'book.' + book, kind: 'title', cloud: 'Rain', here: '<b>Snow</b>' }].map(note => ({ at: desk.time, note }))
    await desk.open()
    await settings(desk)
    await press(desk, '#sync', 'Changed on two devices (3)')
    assert.match(text(desk, '#modal'), /deleted on one device and changed on another, so it’s back.*The other was “<b>Snow<\/b>”/)
    assert.deepEqual(desk.notes.map(n => n.note.id), [id(81), id(82)])
    for (let i = 0; i < 2; i++) await press(desk, '#modal .sync-note', 'Done')
    assert.deepEqual(desk.notes, [])
    assert.match(text(desk, '#modal'), /Nothing left to look at/)
    // The app looked a minute ago, and says so. The store alone couldn't know.
    assert.match(text(desk, '#sync'), /Up to date with iCloud/)
  },
  async 'both versions of one that can’t be combined'() {
    const desk = new Desk('iphone'), name = 'chapter.' + id(1)
    desk.writeBook('One.', 'Two.')
    desk.status = { ...good(desk), state: 'refused', held: { refused: 1, damaged: 1 }, stopped: [{ name, why: 'refused' }, { name: 'day.' + yesterday, why: 'damaged' }] }
    desk.versions = { [name]: { name, here: { text: 'One.' }, cloud: { text: 'One, and more.' } }, ['day.' + yesterday]: { name: 'day.' + yesterday, here: { text: 'Fog.' } } }
    await desk.open()
    await settings(desk)
    assert.match(text(desk, '#sync'), /couldn’t combine the two versions of: ?“Chapter 1” in “Rain”/)
    await press(desk, '#sync', 'Read both')
    assert.deepEqual([...desk.page.document.querySelectorAll('#modal .sync-text')].map(el => el.textContent), ['One.', 'One, and more.'])
    assert.equal(desk.page.document.querySelectorAll('#modal [data-action=sync-save]').length, 2)
    await desk.page.click('#modal [data-action=close]')
    await desk.page.act('sync-versions', { name: 'day.' + yesterday })
    assert.match(text(desk, '#modal'), /Fog\..*In iCloud ?Wordhoard can’t read this version/)
  },
  async 'after iCloud lost it, the other version isn’t said to be in iCloud'() {
    const desk = new Desk('iphone'), name = 'chapter.' + id(1)
    desk.writeBook('One.', 'Two.')
    desk.status = { ...good(desk), state: 'zoneLost', held: { refused: 1 }, stopped: [{ name, why: 'refused' }] }
    desk.versions = { [name]: { name, here: { text: 'One.' }, cloud: { text: 'One, and more.' }, kept: true } }
    await desk.open()
    await settings(desk)
    await press(desk, '#sync', 'Read both')
    assert.match(text(desk, '#modal'), /On this iPhone.*One\..*From another device.*One, and more\./)
    assert.doesNotMatch(text(desk, '#modal'), /iCloud/)
    assert.equal(desk.page.part<UI>('sync-ui').fileFor('cloud')?.name, 'Chapter 1 in Rain - other device')
  },
  async 'a version that only this device still has isn’t said to be in iCloud, also when sync goes on'() {
    const desk = new Desk('iphone'), name = 'chapter.' + id(1), other = 'day.' + yesterday
    desk.writeBook('One.', 'Two.')
    desk.status = { ...good(desk), state: 'refused', held: { refused: 1 }, stopped: [{ name, why: 'refused', kept: true }] }
    await desk.open()
    await settings(desk)
    assert.match(text(desk, '#sync'), /couldn’t combine the two versions of: ?“Chapter 1” in “Rain”.*Both are on this iPhone, and neither has changed\. Wordhoard tries again each day, and when either version changes\./)
    assert.doesNotMatch(text(desk, '#sync'), /the other is in iCloud/)
    // One of each: every page is named beside what is true of it.
    desk.status = { ...desk.status, held: { refused: 2 }, stopped: [{ name, why: 'refused', kept: true }, { name: other, why: 'refused' }] }
    await desk.page.act('sync-reload')
    const said = [...desk.page.document.querySelectorAll('#sync .sync-card')].map(card => card.textContent.replace(/\s+/g, ' '))
    assert.match(said.find(card => card.includes('January 7th')) ?? '', /the other is in iCloud/)
    assert.match(said.find(card => card.includes('Chapter 1')) ?? '', /Both are on this iPhone/)
  },
  async 'the first question after iCloud lost what had arrived'() {
    const desk = new Desk('iphone')
    desk.write(today, 'Rain.')
    desk.status = { ...good(desk), state: 'ask', question: { ...first, kept: true } }
    await desk.open()
    assert.match(text(desk, '#sync-line'), /^There’s writing from your other devices and here\. Nothing has been combined yet\./)
    await settings(desk)
    assert.match(text(desk, '#sync'), /There’s writing from your other devices and here\./)
    await press(desk, '#sync', 'Look at both')
    assert.match(text(desk, '#modal'), /There’s writing from your other devices and on this iPhone\. .*Other devices2122.*This iPhone2192/)
    assert.doesNotMatch(text(desk, '#modal'), /iCloud/)
  },
  async 'text that couldn’t be combined is listed as that, and not as replaced or deleted'() {
    const desk = new Desk()
    desk.writeBook('One.')
    desk.status = good(desk)
    const body = (text: string) => ({ text, title: '', origins: [[0, text.length, 'typed', yesterday]] })
    desk.copies = [{ id: id(71), name: 'chapter.' + id(5), title: '', at: desk.time, reason: 'waiting', body: { id: id(5), book: id(6), ...body('Nobody came.') } },
      { id: id(72), name: 'day.' + yesterday, title: '', at: desk.time, reason: 'waiting', body: { date: yesterday, ...body('Fog.') } }]
    await desk.open()
    await settings(desk)
    // Without a word here he would have no reason to look into that list.
    assert.match(text(desk, '#sync'), /Some text from your other devices couldn’t go into your pages\. It stays on this Mac for 30 days, under “Text that sync replaced”\./)
    await press(desk, '#sync', 'Text that sync replaced')
    assert.match(text(desk, '#modal'), /So does text from your other devices that Wordhoard couldn’t combine with yours\./)
    const rows = [...desk.page.document.querySelectorAll('#modal .row')].map(row => row.textContent.replace(/\s+/g, ' ').trim())
    assert.match(rows[0] ?? '', /^A chapter ?Not combined \d+:\d\d.* · Nobody came\.$/)
    assert.match(rows[1] ?? '', /January 7th, 2027 ?Not combined .* · Fog\.$/)
    await desk.page.click([...desk.page.document.querySelectorAll<HTMLElement>('#modal .row')][0]!)
    assert.equal(text(desk, '#modal .sync-text'), 'Nobody came.')
    assert.ok(button(desk, '#modal', 'Download'))
  },
  async 'what can’t be read here is named'() {
    const desk = new Desk('iphone')
    desk.status = { ...good(desk), stopped: [{ name: 'day.' + yesterday, why: 'unread' }] }
    await desk.open()
    await settings(desk)
    assert.match(text(desk, '#sync'), /Everything else is up to date with iCloud.*Wordhoard can’t read this on this iPhone, so it isn’t sent to iCloud:.*January.*Nothing has been deleted, and everything else still syncs\./)
    assert.ok(!desk.page.find('#sync [data-action=sync-versions]'))
  },
  async 'an older status that comes late changes nothing'() {
    const desk = new Desk('iphone')
    desk.status = good(desk)
    await desk.open()
    await settings(desk)
    await native(desk, { number: 8, state: 'syncing', waiting: 7 })
    await native(desk, { number: 10, state: 'idle', waiting: 0 })
    await native(desk, { number: 9, state: 'syncing', waiting: 7 })
    assert.match(text(desk, '#sync'), /Up to date with iCloud/)
    // The same for the answer to a button.
    desk.app = () => ({ ...desk.status, number: 11, state: 'syncing', waiting: 2 })
    desk.page.click(button(desk, '#sync', 'Sync now'))
    await native(desk, { number: 12, state: 'idle', waiting: 0 })
    await desk.page.due()
    assert.match(text(desk, '#sync'), /Up to date with iCloud/)
  },
  async 'turning it off keeps everything, and says what hasn’t been sent'() {
    const desk = new Desk('ipad')
    desk.status = { ...good(desk), waiting: 2 }
    desk.app = () => ({ enabled: false, state: 'off' })
    await desk.open()
    await settings(desk)
    await toggle(desk)
    assert.match(text(desk, '#modal'), /stays on this iPad\. Some of it isn’t in iCloud yet\. What you write from now on/)
    await press(desk, '#modal', 'Turn off sync')
    assert.deepEqual(desk.orders, ['disable'])
    assert.equal(desk.page.toast, 'Sync is off. Your writing is all still here.')
  },
  async 'using another account asks once more'() {
    const desk = new Desk()
    desk.status = { ...good(desk), state: 'otherAccount' }
    desk.app = order => order === 'choose account' ? { ...good(desk), state: 'ask', question: first } : {}
    await desk.open()
    await settings(desk)
    await press(desk, '#sync', 'Use this account')
    assert.deepEqual(desk.orders, [])
    assert.match(text(desk, '#modal'), /whole journal/)
    await press(desk, '#modal', 'Use this account')
    assert.deepEqual(desk.orders, ['choose account'])
    assert.match(text(desk, '#modal'), /Combine your writing/)
    await desk.page.click('#modal [data-action=close]')
    await native(desk, { state: 'otherAccount', question: undefined })
    await press(desk, '#sync', 'Check again')
    assert.equal(desk.orders.at(-1), 'resume')
    assert.equal(desk.page.toast, 'It’s still a different account.')
  },
  async 'nothing goes to somebody else’s account without that question, whatever he presses'() {
    for (const [state, label, order] of [['zoneLost', 'Upload it again', 'choose upload'], ['otherLibrary', 'Combine again', 'choose combine'], ['off', '', 'enable']] as const) {
      const desk = new Desk('iphone')
      desk.status = state === 'off' ? { enabled: false, state } : { ...good(desk), state }
      desk.app = sent => sent === order ? { ...good(desk), state: 'otherAccount' } : sent === 'choose account' ? good(desk) : {}
      await desk.open()
      await settings(desk)
      if (label) await press(desk, '#sync', label)
      else { await toggle(desk); await press(desk, '#modal', 'Turn on sync') }
      assert.deepEqual(desk.orders, [order])
      assert.match(text(desk, '#modal'), /Put your journal in this account\?.*A different iCloud account is signed in on this iPhone.*Anyone who uses that account can read them\./, state)
      assert.doesNotMatch(desk.page.toast, /Sync is on/)
      await press(desk, '#modal', 'Cancel')
      assert.deepEqual(desk.orders, [order])
      assert.match(text(desk, '#sync .sync-card'), /A different iCloud account is signed in on this iPhone\. Nothing has been sent to it\./)
      await press(desk, '#sync', 'Use this account')
      await press(desk, '#modal', 'Use this account')
      assert.deepEqual(desk.orders, [order, 'choose account'])
      assert.match(desk.page.toast, /Sync is on/)
    }
  },
  async 'a version with another place in iCloud asks before it connects'() {
    const desk = new Desk('iphone')
    desk.write(yesterday, 'Fog.')
    desk.status = { ...good(desk), state: 'otherPlace' }
    desk.app = order => order === 'choose place' ? { ...good(desk), state: 'ask', question: first } : {}
    await desk.open()
    assert.match(text(desk, '#sync-line'), /^Sync has paused, because this version of Wordhoard uses a different place in iCloud\. Look$/)
    await settings(desk)
    assert.match(text(desk, '#sync .sync-card'), /Nothing has been sent to the new place, and your writing on this iPhone hasn’t changed\./)
    await press(desk, '#sync', 'Connect to the new place')
    assert.deepEqual(desk.orders, [])
    assert.match(text(desk, '#modal'), /whole journal.*includes everything you wrote to try sync/)
    await press(desk, '#modal', 'Cancel')
    assert.deepEqual(desk.orders, [])
    await press(desk, '#sync', 'Connect to the new place')
    await press(desk, '#modal', 'Connect')
    assert.deepEqual(desk.orders, ['choose place'])
    assert.match(text(desk, '#modal'), /Combine your writing/)
  },
  // Simon's iPhone: build 2 had sync on in the zone for tries, with little or nothing written.
  async 'before it connects, a few pages are named, and how to leave them out'() {
    const desk = new Desk('iphone')
    desk.write(yesterday, 'Just trying this out.')
    desk.status = { ...good(desk), state: 'otherPlace' }
    const there = [{ name: 'day.2027-01-05', title: '', start: 'The ferry was late.' }, { name: 'book.' + book, title: 'Rain', start: '' }]
    desk.app = order => order === 'choose place' ? { ...good(desk), state: 'ask', question: { kind: 'first', cloud: counts(1, 1), here: counts(1, 0), together: counts(2, 1), there } } : {}
    await desk.open()
    await settings(desk)
    await press(desk, '#sync', 'Connect to the new place')
    assert.match(text(desk, '#modal'), /On this iPhone now ?Thursday, January 7th, 2027 ?Just trying this out\..*Then delete Wordhoard from this iPhone, install it again and turn on sync\. That deletes everything in the list above for good\./)
    assert.deepEqual(desk.orders, [])
    await press(desk, '#modal', 'Connect')
    assert.match(text(desk, '#modal'), /In iCloud now ?Tuesday, January 5th, 2027 ?The ferry was late\. ?“Rain” ?On this iPhone now ?Thursday.*choose Not now\./)
  },
  async 'an iPhone without writing says that nothing is sent, and what to do on the Mac'() {
    const desk = new Desk('iphone')
    desk.status = { ...good(desk), state: 'otherPlace' }
    desk.app = order => order === 'choose place' ? { ...good(desk), alone: true } : {}
    await desk.open()
    await settings(desk)
    assert.match(text(desk, '#sync .sync-card'), /There’s no writing on this iPhone yet\. Connect, and the writing in the new place comes here\./)
    await press(desk, '#sync', 'Connect to the new place')
    assert.match(text(desk, '#modal'), /no writing on this iPhone, so nothing is sent/)
    assert.doesNotMatch(text(desk, '#modal'), /whole journal|install it again/)
    await press(desk, '#modal', 'Connect')
    assert.match(desk.page.toast, /There’s no writing in iCloud yet/)
    assert.match(text(desk, '#sync .sync-status'), /^Connected to iCloud, \d\d?:\d\d(:\d\d)?(\s[AP]M)?\. There’s no Wordhoard writing in it yet\.$/)
    assert.match(text(desk, '#sync .sync-card'), /turn on sync on the Mac too: ?Open Wordhoard 1\.1\.0 or later on the Mac, and turn on Sync with iCloud in its Settings\. Use the same Apple Account on both\./)
    // Above the empty page too, where he looks first.
    await desk.page.act('', { go: 'write' })
    await desk.wait(second)
    assert.match(text(desk, '#sync-line'), /^If you write on a Mac too, turn on sync there as well\. How$/)
    // The Mac has sent something.
    await native(desk, { alone: undefined })
    assert.equal(text(desk, '#sync-line'), '')
  },
  async 'the only device that syncs says so, also with writing on it'() {
    for (const kind of ['iphone', 'mac'] as const) {
      const desk = new Desk(kind)
      desk.write(yesterday, 'Fog.')
      desk.status = { ...good(desk), alone: true, ...(kind === 'mac' && { copy: '~/Library/Application Support/Wordhoard/backups/before-icloud-2027-01-08.json.gz' }) }
      await desk.open()
      assert.equal(text(desk, '#sync-line'), '')
      await settings(desk)
      assert.match(text(desk, '#sync .sync-status'), /^Up to date with iCloud/)
      assert.match(text(desk, '#sync .sync-card'), kind === 'mac' ? /^Nothing from another device is in iCloud yet\. On your iPhone, iPad or other Mac, open Wordhoard’s Settings/ : /^Nothing from another device is in iCloud yet\. To see the writing from your Mac here/)
      assert.equal(!!desk.page.find('.sync-backup'), kind === 'mac')
      if (kind === 'iphone') continue
      assert.match(text(desk, '.sync-backup'), /^Before sync started, Wordhoard saved a full copy of your journal on this Mac: ~\/Library\/Application Support\/Wordhoard\/backups\/before-icloud-2027-01-08\.json\.gz Show in Finder$/)
      await press(desk, '.sync-backup', 'Show in Finder')
      assert.equal(desk.orders.at(-1), 'showCopy')
      // Something is wrong or under way: nothing about other devices then.
      for (const state of ['offline', 'syncing', 'full', 'signedOut']) {
        await native(desk, { state })
        assert.doesNotMatch(text(desk, '#sync'), /from another device/, state)
      }
    }
  },
  async 'turning sync on in such a version asks as well'() {
    const desk = new Desk('iphone')
    desk.status = { enabled: false, state: 'off' }
    desk.app = order => order === 'enable' ? { ...good(desk), state: 'otherPlace' } : {}
    await desk.open()
    await settings(desk)
    await toggle(desk)
    await press(desk, '#modal', 'Turn on sync')
    assert.deepEqual(desk.orders, ['enable'])
    assert.match(text(desk, '#modal'), /Connect to the new place\?/)
    assert.notEqual(desk.page.toast, 'Sync is on. The first time can take a while.')
    await press(desk, '#modal', 'Cancel')
    assert.match(text(desk, '#sync .sync-status'), /^Sync has paused/)
  },
  async 'a lost copy is uploaded again only when he says so'() {
    const desk = new Desk()
    desk.status = { ...good(desk), state: 'zoneLost' }
    let fails = true
    desk.app = order => order === 'choose upload' ? fails ? { ...good(desk), state: 'zoneLost', failed: 'offline' } : good(desk) : {}
    await desk.open()
    await settings(desk)
    // What will be deleted is said before, not after.
    assert.match(text(desk, '#sync'), /After a reset nobody can read the old copy in iCloud, so Wordhoard deletes it before it uploads your writing again\./)
    assert.deepEqual(desk.orders, [])
    await press(desk, '#sync', 'Upload it again')
    assert.deepEqual(desk.orders, ['choose upload'])
    assert.match(text(desk, '#modal'), /couldn’t reach iCloud\. Everything on this Mac is still here\./)
    fails = false
    await press(desk, '#modal', 'Try again')
    assert.deepEqual(desk.orders, ['choose upload', 'choose upload'])
    assert.match(desk.page.toast, /Sync is on/)
  },
  async 'a new journal has no zeros on its first page'() {
    const desk = new Desk('iphone')
    await desk.page.open()
    await desk.wait(second)
    assert.deepEqual([text(desk, '.month-title'), text(desk, '#writing-days')], ['January', 'Day 1 starts with your first word.'])
    await desk.type('Rain.')
    await desk.saved()
    assert.deepEqual([text(desk, '.month-title'), text(desk, '#writing-days')], ['January', 'Day 1 · 1 day this month'])
  },
  async 'opening Today offers sync once, and nothing is turned on before the tap'() {
    for (const kind of ['iphone', 'ipad'] as const) {
      // Nothing to sync yet, or only the words of the first day.
      for (const text of ['', 'Fog.']) {
        const first = new Desk(kind)
        if (text) first.write(today, text)
        first.signedIn = true
        await first.page.open()
        await first.wait(minute)
        assert.deepEqual([first.page.dialog, first.offers], [undefined, 0])
      }
      const desk = new Desk(kind)
      desk.write(yesterday, 'Fog.')
      desk.signedIn = true
      desk.app = order => order === 'enable' ? good(desk) : {}
      await desk.page.open()
      assert.match(text(desk, '#modal'), /^Write on all your devices ?Wordhoard can keep your journal and manuscripts the same on your iPhone, iPad and Mac, through your own iCloud account\. ?Not now ?Sync with iCloud$/)
      await desk.wait(minute)
      assert.deepEqual([desk.orders, desk.offers], [[], 1])
      assert.ok(!desk.requests.some(({ method, path }) => method !== 'GET' && path.includes('sync')))
      await press(desk, '#modal', 'Sync with iCloud')
      assert.deepEqual(desk.orders, ['enable'])
      assert.equal(desk.page.dialog, undefined)
      assert.match(desk.page.toast, /^Sync is on\./)
    }
  },
  async 'once answered or closed, the offer never comes back'() {
    const answers: ((desk: Desk) => Promise<unknown>)[] = [desk => press(desk, '#modal', 'Not now'), desk => desk.page.click('#modal header [data-action=close]')]
    for (const answer of answers) {
      const desk = new Desk('iphone'), storage = desk.page.setup.storage = new Map<string, string>()
      desk.write(yesterday, 'Fog.')
      desk.signedIn = true
      const page = new LivePage({ ...desk.page.setup, storage })
      await page.open()
      assert.ok(page.dialog)
      await answer(Object.assign(desk, { page }))
      assert.equal(page.dialog, undefined)
      const offers = desk.offers, again = new LivePage({ ...desk.page.setup, storage })
      await again.open()
      await again.due()
      assert.equal(again.dialog, undefined)
      assert.deepEqual([desk.orders, desk.offers], [[], offers])
    }
  },
  async 'the offer waits for iCloud, and never comes between a writer and the text'() {
    const opened = async (change: (desk: Desk) => void) => { const desk = new Desk('iphone'); desk.write(yesterday, 'Fog.'); desk.signedIn = true; change(desk); await desk.page.open(); await desk.page.due(); return desk }
    // Signed out, sync already on, and on the Mac.
    assert.equal((await opened(desk => { desk.signedIn = false })).page.dialog, undefined)
    const on = await opened(desk => { desk.status = good(desk) })
    assert.deepEqual([on.page.dialog, on.offers], [undefined, 0])
    const mac = new Desk('mac')
    mac.write(yesterday, 'Fog.')
    mac.signedIn = true
    await mac.page.open()
    assert.deepEqual([mac.page.dialog, mac.offers], [undefined, 0])
    // Someone begins while the app still asks.
    const begin: Record<string, (desk: Desk) => unknown> = {
      'a tap': desk => desk.page.document.body.dispatchEvent(new desk.page.window.Event('pointerdown', { bubbles: true })),
      'the keyboard': desk => { desk.page.native({ kind: 'keyboard', visible: 'yes' }) },
      'the caret': desk => { desk.editor.focus() },
      'another page': desk => desk.page.act('', { go: 'library' }),
      'a window': desk => desk.page.click('[data-action=more]'),
    }
    for (const [what, begun] of Object.entries(begin)) {
      let answer = (_: boolean) => {}
      const desk = await opened(desk => { desk.signedIn = () => new Promise(resolve => { answer = resolve }) })
      assert.equal(desk.offers, 1, what)
      await begun(desk)
      const before = text(desk, '#modal')
      answer(true)
      await desk.page.due()
      assert.equal(text(desk, '#modal'), before, what)
      assert.doesNotMatch(before, /all your devices/, what)
      // It hasn't been seen, so it can come another time.
      assert.equal(desk.page.window.localStorage.getItem('ink:sync-offered'), null, what)
    }
  },
  async 'an offer missed by a quick tap comes when the app is opened again'() {
    const desk = new Desk('iphone')
    desk.write(yesterday, 'Fog.')
    let answer = (_: boolean) => {}, hidden = false
    desk.signedIn = () => new Promise(resolve => { answer = resolve })
    await desk.page.open()
    Object.defineProperty(desk.page.document, 'hidden', { get: () => hidden, configurable: true })
    const seen = async (now: boolean) => { hidden = !now; desk.page.document.dispatchEvent(new desk.page.window.Event('visibilitychange')); await desk.page.due() }
    desk.page.document.body.dispatchEvent(new desk.page.window.Event('pointerdown', { bubbles: true }))
    answer(true)
    await desk.page.due()
    assert.equal(desk.page.dialog, undefined)
    desk.signedIn = true
    await seen(false)
    assert.deepEqual([desk.page.dialog, desk.offers], [undefined, 1])
    await seen(true)
    assert.match(text(desk, '#modal'), /^Write on all your devices/)
    // Left without an answer, it's still there.
    await seen(false)
    await seen(true)
    assert.ok(desk.page.dialog)
    assert.equal(desk.offers, 2)
  },
  async 'someone who has used the switch in Settings isn’t offered sync'() {
    const desk = new Desk('iphone')
    desk.write(yesterday, 'Fog.')
    await desk.open()
    await settings(desk)
    await toggle(desk)
    await press(desk, '#modal', 'Keep sync off')
    desk.signedIn = true
    await desk.page.act('', { go: 'today' })
    await native(desk, {})
    assert.equal(desk.page.dialog, undefined)
    assert.equal(desk.offers, 1, 'only when the app was opened')
  },
  // It said once that the writing could be lost, before the page knew that sync was on.
  async 'the first screen says nothing about backups, whatever sync does'() {
    for (const on of [true, false]) {
      const desk = new Desk('iphone'), quiet = () => assert.doesNotMatch(text(desk, 'main'), /backup|lose/i)
      desk.write('2026-12-20', 'Snow.')
      if (on) desk.status = good(desk)
      await desk.page.open()
      quiet()
      await desk.wait(minute)
      quiet()
    }
  },
  async 'signed out for a day: a line says that what he writes is only here'() {
    const desk = new Desk('iphone')
    desk.write(today, 'Rain.')
    desk.status = { ...good(desk), state: 'signedOut' }
    await desk.open()
    assert.ok(!desk.page.find('#sync-line'))
    desk.time += 25 * hour
    await native(desk, {})
    await desk.page.act('', { go: 'today' })
    assert.match(text(desk, '#sync-line'), /^You’re signed out of iCloud\. What you write is saved only on this iPhone\. ?Look$/)
    await press(desk, '#sync-line', 'Look')
    await desk.wait(second)
    await native(desk, { waiting: 21 })
    assert.match(text(desk, '#sync .sync-card'), /21 changes are waiting to go to iCloud/)
    await desk.page.act('', { go: 'today' })
    assert.ok(!desk.page.find('#sync-line'), 'he has looked')
    await native(desk, { state: 'idle', waiting: 0 })
    desk.time += 25 * hour
    await native(desk, { state: 'signedOut' })
    await desk.page.act('', { go: 'today' })
    assert.ok(!desk.page.find('#sync-line'), 'a new day begins when he signs out again')
  },
  async 'turning it off claims only what is true'() {
    const cases: [object, RegExp, RegExp | null][] = [
      [{}, /stays on this Mac and in iCloud\./, null],
      [{ unsure: true }, /stays on this Mac\. What you write from now on/, /in iCloud/],
      [{ state: 'waiting' }, /stays on this Mac\. What you write from now on/, /in iCloud/],
      [{ stopped: [{ name: 'day.' + yesterday, why: 'unread' }] }, /stays on this Mac\. Some of it isn’t in iCloud yet\./, /and in iCloud/],
      [{ held: { refused: 1 }, stopped: [{ name: 'day.' + yesterday, why: 'refused' }] }, /stays on this Mac\. Some of it isn’t in iCloud yet\./, /and in iCloud/],
      [{ held: { damaged: 1 }, stopped: [{ name: 'day.' + yesterday, why: 'damaged' }] }, /stays on this Mac\. What you write from now on/, /in iCloud/],
      [{ unsent: true }, /stays on this Mac\. Some of it isn’t in iCloud yet\./, /and in iCloud/],
      [{ state: 'signedOut', waiting: 21, lastSent: Date.UTC(2026, 11, 29, 9) }, /What you wrote since December 29th, 2026 isn’t in iCloud\./, /and in iCloud/],
      [{ state: 'offline', waiting: 4, lastSent: Date.UTC(2027, 0, 5, 9) }, /What you wrote since January 5th isn’t in iCloud\./, /and in iCloud/],
      [{ rejected: ['day.' + today] }, /Some of it isn’t in iCloud yet\./, /and in iCloud/],
      [{ state: 'zoneLost' }, /stays on this Mac\. What you write from now on/, /in iCloud\./],
      [{ state: 'otherAccount' }, /stays on this Mac\. What you write from now on/, /in iCloud\./],
      [{ state: 'otherPlace' }, /stays on this Mac\. What you write from now on/, /in iCloud\./],
      [{ state: 'offline', lastSent: undefined }, /stays on this Mac\. What you write from now on/, /in iCloud\./],
      [{ state: 'ask', question: first }, /stays on this Mac\. What you write from now on/, /in iCloud\./],
    ]
    for (const [more, there, never] of cases) {
      const desk = new Desk()
      desk.status = { ...good(desk), ...more }
      await desk.open()
      await settings(desk)
      await toggle(desk)
      const said = text(desk, '#modal')
      assert.match(said, there)
      if (never) assert.doesNotMatch(said, never)
    }
  },
  async 'Settings knows what was written a moment ago'() {
    const desk = new Desk()
    desk.write(today, 'Rain.')
    desk.status = good(desk)
    await desk.open()
    // Only the app knows. The store has nothing to count yet.
    const { ask } = desk
    desk.page.setup.ask = async request => {
      const answer = await ask(request)
      if (request.path === '/api/sync/status') delete (answer.body as { unsent?: boolean }).unsent
      return answer
    }
    desk.status.unsent = true
    await settings(desk)
    assert.match(text(desk, '#sync .sync-status'), /^Your latest words are saved on this Mac/)
  },
  async 'Sync now keeps the keyboard where it is, and isn’t started twice'() {
    const desk = new Desk()
    desk.status = good(desk)
    let answer = (_: Record<string, unknown>) => {}
    desk.app = () => new Promise(resolve => { answer = resolve })
    await desk.open()
    await settings(desk)
    const at = button(desk, '#sync', 'Sync now')
    at.focus()
    desk.page.click(at)
    await turn()
    assert.ok(!at.hasAttribute('disabled'))
    assert.equal(at.getAttribute('aria-disabled'), 'true')
    desk.page.click(at)
    await native(desk, { state: 'syncing' })
    desk.page.click(button(desk, '#sync', 'Sync now'))
    assert.deepEqual(desk.orders, ['now'])
    answer({ state: 'idle' })
    await desk.page.due()
    const after = button(desk, '#sync', 'Sync now')
    assert.ok(!after.hasAttribute('aria-disabled'))
    assert.ok(desk.page.document.activeElement === after)
  },
  async 'the first question offers a copy of his own, and says when nothing was changed twice'() {
    const desk = new Desk('iphone')
    desk.write(today, 'Rain.')
    desk.status = { ...good(desk), state: 'ask', question: { ...first, both: 0 } }
    await desk.open()
    await settings(desk)
    await press(desk, '#sync', 'Look at both')
    assert.match(text(desk, '#modal'), /Nothing was changed in both places, so no paragraph appears twice\./)
    await press(desk, '#modal', 'Full backup')
    await desk.wait(second)
    assert.ok(desk.page.dialog, 'the question is still open')
    assert.ok(button(desk, '#modal', 'Combine'))
    await desk.page.click('#modal [data-action=close]')
    await native(desk, { question: { ...first, both: 2 } })
    await press(desk, '#sync', 'Look at both')
    assert.match(text(desk, '#modal'), /two versions one after the other/)
  },
  async 'a deleted chapter in the list is known by its manuscript and its first words'() {
    const desk = new Desk()
    desk.writeBook('One.', 'Two.')
    desk.status = good(desk)
    const kept = (text: string) => ({ text, origins: [[0, text.length, 'typed', yesterday]] })
    desk.copies = [{ id: id(71), name: 'chapter.' + id(5), title: '', at: desk.time, reason: 'merge', body: { id: id(5), book, title: '', gone: false, ...kept('Nobody came\nto the harbour, ' + 'and nobody wrote '.repeat(9)) } },
      { id: id(72), name: 'chapter.' + id(1), title: '', at: desk.time - 48 * hour, reason: 'merge', body: { id: id(1), book, title: '', gone: false, ...kept('Zero.') } },
      { id: id(73), name: `bookday.${yesterday}.${book}`, title: '', at: desk.time, reason: 'merge', body: { book, date: yesterday, order: [id(1)], rows: [{ chapterId: id(1), text: 'One, once.' }, { chapterId: id(2), text: 'Two, twice.' }] } }]
    await desk.open()
    await settings(desk)
    await press(desk, '#sync', 'Text that sync replaced')
    const rows = [...desk.page.document.querySelectorAll('#modal .row')].map(row => row.textContent.replace(/\s+/g, ' ').trim())
    assert.match(rows[0] ?? '', /^A deleted chapter of “Rain” ?Deleted \d+:\d\d ?[AP]?M? · Nobody came to the harbour, and.*…$/)
    assert.match(rows[1] ?? '', /^“Chapter 1” in “Rain” ?Replaced January 6th, .* · Zero\.$/)
    assert.match(rows[2] ?? '', /^“Rain” on Thursday, January 7th, 2027 ?Replaced/)
    await desk.page.click([...desk.page.document.querySelectorAll<HTMLElement>('#modal .row')][2]!)
    assert.match(text(desk, '#modal .sync-text'), /One, once\. ?Two, twice\./)
    assert.ok(button(desk, '#modal', 'Download'))
  },
  async 'the open chapter was deleted on another device: he is told, and can read it'() {
    const desk = new Desk('iphone')
    desk.write(today, 'Rain.')
    desk.writeBook('One.', 'Two is here.', 'Three.')
    desk.status = good(desk)
    await desk.open(2)
    desk.bookFrom('mac', (project, entry) => { restoreChapters(entry, project, project.chapters.filter(c => c.id !== id(2)), desk.time) })
    desk.copies = [{ id: id(70), name: 'chapter.' + id(2), title: '', at: desk.time, reason: 'merge', body: { id: id(2), book, title: '', gone: false, text: 'Two is here.', origins: [[0, 12, 'typed', yesterday]] } }]
    desk.dayFrom('mac', today, text => text + '\nMore.')
    assert.equal(await desk.merge(), 'applied')
    await desk.wait(second)
    assert.equal(desk.editor.value, 'One.')
    assert.match(text(desk, '#sync-line'), /^“Chapter 2” was deleted on your Mac\. You can still read it here for 30 days\. ?Read it$/)
    assert.equal(desk.page.toast, '')
    await press(desk, '#sync-line', 'Read it')
    await desk.wait(second)
    assert.equal(text(desk, '#modal .sync-text'), 'Two is here.')
    assert.ok(button(desk, '#modal', 'Put it back'))
    await desk.page.click('#modal [data-action=close]')
    await desk.page.act('', { go: 'today' })
    assert.ok(!desk.page.find('#sync-line'))
  },
  async 'what arrives is said for the open page only, and in its own words'() {
    const cases: [DeviceKind, (text: string) => string, string][] = [
      ['mac', text => text + '\nMore.', 'This page has new writing from your Mac.'],
      ['iphone', text => text.replace('Rain', 'Rain and hail'), 'This page has new writing from your other iPhone.'],
      ['ipad', () => 'Rain.', 'Some of this page was removed on your iPad.'],
      ['web', text => text.replace('Snow', 'Sun'), 'This page was changed in a browser.'],
    ]
    for (const [from, change, said] of cases) {
      const desk = new Desk('iphone')
      desk.write(today, 'Rain.\nSnow.')
      desk.status = good(desk)
      await desk.open()
      desk.dayFrom(from, today, change)
      assert.equal(await desk.merge(), 'applied')
      assert.equal(desk.page.toast, said)
    }
  },
  async 'a keyboard keeps its place when the status changes'() {
    const desk = new Desk()
    desk.status = { ...good(desk), state: 'otherAccount' }
    await desk.open()
    await settings(desk)
    button(desk, '#sync', 'Use this account').focus()
    await native(desk, { waiting: 7, held: { group: 3 } })
    assert.equal(desk.page.document.activeElement?.textContent, 'Use this account')
    await native(desk, { state: 'idle' })
    assert.equal(desk.page.document.activeElement?.id, 'sync-on')
  },
  async 'an app without sync shows none of it'() {
    for (const kind of ['mac', 'iphone'] as const) {
      const desk = new Desk(kind, false)
      await desk.open()
      await settings(desk)
      assert.ok(!desk.page.find('#sync'))
      assert.ok(!desk.requests.some(r => r.path.startsWith('/api/sync')))
    }
    const old = new Desk(), { ask } = old
    old.page.setup.ask = async request => request.path.startsWith('/api/sync') ? { status: 404, body: { error: 'missing' } } : ask(request)
    await old.open()
    await settings(old)
    assert.ok(!old.page.find('#sync'))
  },
  async 'a choice keeps the words of the day it was written on'() {
    const desk = new Desk(), name = 'day.' + today
    desk.write(today, `${night}\n${never}`)
    desk.status = good(desk)
    keepTwo(desk, name)
    await desk.open()
    const store = desk.page.part<Store>('store'), before = dailyCount(store.entryFor())
    await press(desk, '#sync-line', 'Compare')
    await press(desk, '#modal', 'Keep the first')
    await desk.wait(3 * second)
    const now = dailyCount(store.entryFor())
    assert.ok(now > 0 && now <= before, `${before} → ${now}`)
    await desk.saved()
  },
}

if (argv[1]?.endsWith('sync-ui-checks.ts')) {
  for (const [name, check] of Object.entries(checks)) if (!argv[2] || name.includes(argv[2])) {
    const error = await check().then(() => undefined, (error: unknown) => error instanceof Error ? error.stack ?? error.message : String(error))
    console.log(JSON.stringify({ name, error }))
  }
  exit(0)
}
