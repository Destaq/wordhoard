// The days of tests/days.test.ts. One of them alone, with everything it says:
//   node --no-warnings --experimental-vm-modules tests/day-run.ts '["the same paragraph on both"]'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { argv, env, exit } from 'node:process'
import { randomSource } from './credit-seeds.ts'
import { Days, minute, type DayDevice } from './days.ts'
import { world } from './sync-devices.ts'

const hour = 60 * minute
type Day = (days: Days, mac: DayDevice, phone: DayDevice, pad: DayDevice) => Promise<void>

/** A Mac with a page and a book of two chapters, and a phone with nothing yet. */
async function begin(days: Days, mac: DayDevice) {
  await days.open(mac)
  await mac.today()
  mac.to()
  await mac.types(days.phrase(6) + '\n' + days.phrase(4))
  await newBook(days, mac, 'Rain')
}
async function newBook(days: Days, device: DayDevice, title: string) {
  await days.pass(1500)
  await device.doing(async () => {
    await device.live.act('new')
    const book = device.live.document.querySelector<HTMLInputElement>('[name=kind][value=book]')
    assert.ok(book)
    book.click()
    await device.live.submit('#create', { '#title': title })
  })
  device.to()
  await device.types(days.phrase(5) + '\n' + days.phrase(5))
  await days.pass(1500)
  await device.press('[data-action="chapters"]')
  await device.press('#modal [data-action="add-chapter"]')
  if (device.live.dialog) await device.press('#modal [data-action="close"]')
  device.to()
  await device.types(days.phrase(6))
  await days.pass(1500)
}
/** Both have sync on, and the same writing. */
async function joined(days: Days, mac: DayDevice, phone: DayDevice) {
  await begin(days, mac)
  assert.equal(await mac.on(), false)
  await days.pass(3000)
  assert.match(mac.text, /Up to date with iCloud/)
  await days.open(phone)
  assert.equal(await phone.on(), false, 'asked about an empty phone')
  await days.pass(5000)
  assert.match(phone.text, /Up to date with iCloud/)
  await mac.today()
  await phone.today()
  await days.quietEverywhere(mac, phone)
  days.same([mac, phone])
}
async function write(days: Days, device: DayDevice, words = 3, end = '') {
  const text = days.phrase(words)
  device.to()
  const { value = '' } = device.live.editor ?? {}
  await device.types((value && !/\s$/.test(value) ? '\n' : '') + text + end)
  return text
}
const books = (device: DayDevice) => [...device.store.projects.values()]
const text = (device: DayDevice) => device.live.editor?.value ?? ''

/** Everything in iCloud is gone, and he uploads it again on one device after the other. */
const uploadAgain = (loss: string): Day => async (days, mac, phone) => {
  await joined(days, mac, phone)
  days.change(cloud => { cloud.zone = null; cloud.loss = loss; cloud.records = {} })
  await write(days, mac, 5)
  await write(days, phone, 5)
  await days.pass(5 * minute)
  assert.deepEqual(days.names(), [], 'made a new place in iCloud without asking')
  await mac.settings()
  assert.match(mac.text, /Your writing is no longer in iCloud. Everything on this Mac is still here/)
  await mac.press('#sync [data-action="sync-choose"]')
  await mac.today()
  await days.pass(minute)
  await phone.leave()
  await phone.back()
  await phone.settings()
  assert.match(phone.text, /Sync has paused/)
  await phone.press('#sync [data-action="sync-choose"]')
  if (phone.live.dialog?.textContent.includes('Combine your writing?')) await phone.press('#modal [data-key="first"]')
  await phone.today()
  await days.quietEverywhere()
  days.same()
  await days.tomorrowMorning()
}

export const all: Record<string, [devices: number, day: Day]> = {
  'sync is turned on and both write': [2, async (days, mac, phone) => {
    await joined(days, mac, phone)
    // At the desk in the morning, on the phone at noon, at the desk again.
    await write(days, mac, 20)
    await days.pass(2 * minute)
    await phone.back()
    await write(days, phone, 8)
    await phone.leave()
    await mac.chapter(0, 1)
    await write(days, mac, 12)
    await days.pass(3 * minute)
    await phone.back()
    await phone.chapter(0, 1)
    await write(days, phone, 6)
    await phone.leave()
    await days.quietEverywhere()
    await days.tomorrowMorning()
  }],
  'in the middle of a sentence from one to the other': [2, async (days, mac, phone) => {
    await joined(days, mac, phone)
    const before = text(mac)
    let line = ''
    // The Mac stays as it is on the desk. Nobody clicks away from it.
    for (let turn = 0; turn < 8; turn++) {
      const device = turn % 2 ? phone : mac, more = (turn ? ' ' : '\n') + days.phrase(4)
      if (device === phone) await phone.back()
      await days.pass(turn % 3 * 2000)
      device.to()
      await device.types(more)
      line += more
      if (device === phone) { phone.rests(); await phone.leave() }
      // Up from the desk, and over to the sofa.
      await days.pass(90_000)
    }
    await days.quietEverywhere()
    assert.equal(text(mac), before + line)
    assert.equal(text(phone), before + line)
    await days.tomorrowMorning()
  }],
  'from one to the other without a pause': [2, async (days, mac, phone) => {
    await joined(days, mac, phone)
    for (let turn = 0; turn < 6; turn++) {
      const device = turn % 2 ? phone : mac
      if (device === phone) await phone.back()
      device.to()
      await device.types((turn ? ' ' : '\n') + days.phrase(2))
      if (device === phone) await phone.leave()
      else if (turn % 4 === 0) { await mac.leave(); await mac.back() }
    }
    await days.quietEverywhere()
    days.same()
    // Too fast for a clean line, so a paragraph may be there in two versions.
    days.words(mac, [...days.written])
    await days.tomorrowMorning(days.devices, [...days.written])
  }],
  'the same paragraph on both, without a connection': [2, async (days, mac, phone) => {
    await joined(days, mac, phone)
    const old = days.phrase(3)
    mac.to()
    await mac.types('\n' + old)
    await days.pass(30_000)
    await days.quietEverywhere()
    assert.ok(text(phone).includes(old))
    await mac.offline(true)
    await phone.offline(true)
    const one = ' ' + days.phrase(3), two = ' ' + days.phrase(3)
    mac.to(old)
    await mac.types(one)
    phone.to(old)
    await phone.types(two)
    await days.pass(5 * minute)
    await mac.settings()
    assert.match(mac.text, /can’t reach iCloud right now.*saved on this Mac/)
    await mac.today()
    await mac.offline(false)
    await phone.offline(false)
    await days.quietEverywhere()
    days.same()
    // Both versions, one after the other, and each device says so.
    const kept = old.split(' ')
    days.words(mac, kept)
    days.words(phone, kept)
    for (const device of days.devices) {
      const line = device.live.find('#sync-line')?.textContent ?? ''
      assert.match(line, /A paragraph on this page was changed on two devices. Both versions are here/, device.name)
    }
    await phone.press('#sync-line button')
    assert.match(phone.live.dialog?.textContent ?? '', /Two versions of a paragraph/)
    const choice = (phone.live.dialog?.textContent ?? '').indexOf(one.trim()) < (phone.live.dialog?.textContent ?? '').indexOf(two.trim()) ? ['second', one] : ['first', one]
    await phone.press(`#modal [data-choice="${choice[0]}"]`)
    for (const word of one.trim().split(' ')) { days.removed.add(word); days.oracle.good.set(word, false) }
    await days.quietEverywhere()
    days.words(mac)
    days.words(phone)
    for (const device of days.devices) assert.ok(!device.live.find('#sync-line'), device.name + ' still asks')
    await days.tomorrowMorning()
  }],
  'a day behind': [2, async (days, mac, phone) => {
    await joined(days, mac, phone)
    await phone.offline(true)
    await write(days, phone, 12)
    await phone.chapter(0, 0)
    await write(days, phone, 5)
    await phone.leave()
    await write(days, mac, 15)
    await mac.leave()
    await days.later(26 * hour)
    await mac.back()
    await mac.today()
    await write(days, mac, 10)
    await mac.chapter(0, 0)
    await write(days, mac, 7)
    await days.pass(2 * minute)
    // The phone wakes up on the next day, still without a connection.
    await phone.back()
    await phone.today()
    await write(days, phone, 4)
    await days.pass(2 * minute)
    await phone.offline(false)
    await days.quietEverywhere()
    days.same()
    assert.equal(mac.store.entries.size, 2)
    await days.tomorrowMorning()
  }],
  'midnight with both open': [2, async (days, mac, phone) => {
    await joined(days, mac, phone)
    await days.later(new Date(days.time).setUTCHours(23, 58, 0, 0) - days.time)
    mac.to()
    phone.to()
    for (let i = 0; i < 6; i++) {
      await mac.types((i ? ' ' : '\n') + days.phrase(1))
      if (i % 2) await phone.types((i > 1 ? ' ' : '\n') + days.phrase(1))
      await days.pass(40_000)
    }
    mac.rests()
    phone.rests()
    await days.pass(5 * minute)
    await mac.today()
    await phone.today()
    await write(days, mac, 5)
    await write(days, phone, 5)
    await days.quietEverywhere()
    days.same()
    days.words(mac, [...days.written])
    await days.tomorrowMorning(days.devices, [...days.written])
  }],
  'an older copy of the journal is put back': [2, async (days, mac, phone) => {
    await joined(days, mac, phone)
    await mac.quit()
    days.keep(mac, 'old')
    await days.open(mac)
    await write(days, mac, 9)
    await mac.chapter(0, 1)
    await write(days, mac, 9)
    await days.quietEverywhere()
    await phone.back()
    await write(days, phone, 4)
    await days.quietEverywhere()
    await days.later(3 * hour)
    await mac.quit()
    days.putBack(mac, 'old')
    // It writes on before iCloud is there again.
    await mac.offline(true)
    await days.open(mac)
    await mac.today()
    await write(days, mac, 5)
    await mac.offline(false)
    await days.quietEverywhere()
    days.same()
    days.words(phone, [...days.written])
    await days.tomorrowMorning(days.devices, [...days.written])
  }],
  'a copy of the journal on a second Mac': [2, async (days, mac, phone) => {
    // The phone plays the second Mac here: another computer with the same file.
    await begin(days, mac)
    await mac.on()
    await days.pass(5000)
    await mac.quit()
    days.keep(mac, 'copy')
    await days.open(phone)
    await phone.quit()
    days.putBack(phone, 'copy')
    await days.open(mac)
    await days.open(phone)
    await mac.today()
    await phone.today()
    for (let i = 0; i < 3; i++) {
      await write(days, mac, 3)
      await write(days, phone, 3)
      await days.pass(40_000)
      await days.quietEverywhere()
      days.same()
    }
    await days.tomorrowMorning()
  }],
  'iCloud is full': [2, async (days, mac, phone) => {
    await joined(days, mac, phone)
    days.fault(mac, 'space', [{ call: 'save', kind: 'full' }])
    const waits = await write(days, mac, 6)
    await days.pass(minute)
    await mac.settings()
    assert.match(mac.text, /iCloud is full\. Your writing is saved on this Mac.*Writing from your other devices still arrives.*Free some space/)
    await mac.today()
    // The phone has sent something before it filled up.
    const arrives = await write(days, phone, 5)
    await phone.leave()
    mac.rests()
    await days.pass(3 * minute)
    assert.ok(text(mac).includes(arrives), 'nothing arrives any more')
    assert.ok(text(mac).includes(waits))
    await write(days, mac, 5)
    await days.pass(minute)
    await phone.back()
    assert.ok(!text(phone).includes(waits))
    // There is room again.
    days.fault(mac, 'space', [])
    await mac.now_()
    await mac.today()
    await days.quietEverywhere()
    days.same()
    await days.tomorrowMorning()
  }],
  'signed out of iCloud': [2, async (days, mac, phone) => {
    await joined(days, mac, phone)
    phone.signedOut(true)
    await phone.app('account')
    await days.settle()
    await write(days, phone, 5)
    await write(days, mac, 5)
    await days.pass(5 * minute)
    await phone.settings()
    assert.match(phone.text, /signed out of iCloud on this iPhone/)
    phone.signedOut(false)
    await phone.press('#sync [data-action="sync-resume"]')
    await phone.today()
    await days.quietEverywhere()
    days.same()
    await days.tomorrowMorning()
  }],
  'another iCloud account, and back': [2, async (days, mac, phone) => {
    await joined(days, mac, phone)
    mkdirSync(join(days.place.folder, 'other'))
    days.place.write('../other/cloud', { format: 1, seq: 0, account: 'a2', zone: null, records: {} })
    await mac.quit()
    mac.icloud = 'other'
    await days.open(mac)
    await mac.today()
    await write(days, mac, 6)
    await days.pass(5 * minute)
    assert.deepEqual(days.names('other'), [], 'writing went to someone else')
    await mac.settings()
    assert.match(mac.text, /A different iCloud account is signed in on this Mac. Nothing has been sent to it/)
    // The first account again. Nothing has to be answered.
    await mac.quit()
    mac.icloud = 'cloud'
    await days.open(mac)
    await mac.settings()
    if (/different iCloud account/.test(mac.text)) await mac.press('#sync [data-action="sync-resume"]')
    await mac.today()
    await days.quietEverywhere()
    days.same()
    // And this time it is meant to go to the other one.
    await mac.quit()
    mac.icloud = 'other'
    await days.open(mac)
    await mac.settings()
    await mac.press('#sync [data-action="sync-account"]')
    await mac.press('#modal [data-action="sync-choose"]')
    await mac.today()
    await days.quietEverywhere(mac)
    assert.ok(days.names('other').filter(name => name.startsWith('chapter.')).length >= 2)
    // The phone follows, and both have everything there.
    await write(days, phone, 5)
    await days.pass(minute)
    await phone.quit()
    phone.icloud = 'other'
    await days.open(phone)
    await phone.settings()
    await phone.press('#sync [data-action="sync-account"]')
    await phone.press('#modal [data-action="sync-choose"]')
    if (phone.live.dialog?.textContent.includes('Combine your writing?')) await phone.press('#modal [data-key="first"]')
    await phone.today()
    await days.quietEverywhere()
    days.same()
    await days.tomorrowMorning()
  }],
  'two full journals meet': [2, async (days, mac, phone) => {
    for (const device of [mac, phone]) {
      await days.open(device)
      if (device === mac) await mac.offline(false)
    }
    for (let day = 0; day < 4; day++) {
      for (const device of [mac, phone]) {
        if (device === phone && day === 1) continue
        await device.back()
        await device.today()
        await write(days, device, 6, '\n' + days.phrase(4))
        if (day === 0) { await newBook(days, device, device === mac ? 'Rain' : 'Sun'); await device.today() }
        await device.leave()
      }
      await days.later(24 * hour)
    }
    await mac.back()
    await phone.back()
    assert.equal(await mac.on(), false)
    await days.pass(5000)
    // Not yet. Nothing may have changed on either side.
    const before = text(phone), sent = days.names().length
    assert.equal(await phone.on('Not now'), true)
    await days.pass(2 * minute)
    assert.match(phone.text, /Nothing leaves this iPhone until you turn it on/)
    assert.equal(phone.store.projects.size, 1)
    assert.equal(days.names().length, sent)
    await phone.today()
    assert.equal(text(phone), before)
    assert.equal(await phone.on(), true)
    await mac.today()
    await phone.today()
    await days.quietEverywhere()
    days.same()
    assert.equal(books(mac).length, 2)
    await days.tomorrowMorning()
  }],
  'sync off and on again': [2, async (days, mac, phone) => {
    await joined(days, mac, phone)
    await phone.off()
    await phone.today()
    const sent = days.names().length
    await write(days, phone, 5)
    await newBook(days, phone, 'Sun')
    await phone.today()
    await write(days, mac, 5)
    await days.pass(5 * minute)
    assert.equal(books(mac).length, 1)
    assert.equal(days.names().length, sent)
    await mac.off()
    await mac.today()
    await write(days, mac, 4)
    await days.pass(5 * minute)
    await mac.on()
    await phone.on()
    await mac.today()
    await phone.today()
    await days.quietEverywhere()
    days.same()
    assert.equal(books(mac).length, 2)
    await days.tomorrowMorning()
  }],
  'Wordhoard’s data is deleted from iCloud': [2, uploadAgain('deletedByUser')],
  'iCloud’s security is reset': [2, uploadAgain('keychainReset')],
  'a chapter is deleted on one and wanted on the other': [2, async (days, mac, phone) => {
    await joined(days, mac, phone)
    await mac.chapter(0, 1)
    await write(days, mac, 220)
    await days.quietEverywhere()
    await phone.chapter(0, 0)
    await mac.doing(() => mac.live.act('delete'))
    await mac.press('[data-action="confirm-delete"]')
    await days.pass(minute)
    await phone.leave()
    await phone.back()
    phone.rests()
    await days.pass(5000)
    const line = phone.live.find('#sync-line')?.textContent ?? ''
    assert.match(line, /was deleted on your Mac\. It’s still here\./)
    await phone.press('#sync-line button')
    await phone.press('#modal [data-value="keep"]')
    await days.quietEverywhere()
    days.same()
    await days.tomorrowMorning()
  }],
  'a manuscript that can’t be read': [2, async (days, mac, phone) => {
    await joined(days, mac, phone)
    await days.quietEverywhere()
    const [book] = phone.store.projects.keys()
    assert.ok(book)
    await phone.quit()
    days.damage(phone, book)
    await days.open(phone)
    await phone.today()
    const next = await write(days, phone, 4)
    await days.pass(minute)
    await mac.today()
    const more = await write(days, mac, 3)
    for (const device of [mac, phone]) device.rests()
    await days.pass(3 * minute)
    assert.ok(text(mac).includes(next), 'the phone sends nothing any more: ' + JSON.stringify(phone.status))
    assert.ok(text(phone).includes(more), 'nothing arrives any more: ' + JSON.stringify(phone.status))
    await phone.settings()
    assert.match(phone.text, /can’t read (this|these) on this iPhone, so (it isn’t|they aren’t) sent to iCloud:.*manuscript/)
    // The Mac still has it whole.
    days.words(mac)
  }],
  'the apps are killed in the middle of a word': [2, async (days, mac, phone) => {
    await joined(days, mac, phone)
    for (let i = 0; i < 4; i++) {
      const device = i % 2 ? phone : mac, other = i % 2 ? mac : phone
      await write(days, other, 3)
      const word = days.phrase(2)
      device.to()
      await device.types('\n' + word)
      if (i > 1) void device.app('returned')
      await device.kill()
      await days.pass(30_000)
      await days.open(device)
      // What wasn't saved is offered, and put back.
      const drafts = device.store.drafts()
      if (drafts.length) {
        const missing = word.split(' ').filter(w => !device.words().has(w))
        for (const w of missing) assert.ok(JSON.stringify(drafts).includes(w), 'lost ' + w)
        await device.today()
        if (missing.length) { device.to(); await device.types('\n' + missing.join(' ')) }
        await days.pass(1500)
        for (const draft of device.store.drafts()) await device.store.discardDraft(draft.key)
      } else await device.today()
    }
    await days.quietEverywhere()
    days.same()
    await days.tomorrowMorning()
  }],
  'three devices, each for a while without the others': [3, async (days, mac, phone, pad) => {
    await joined(days, mac, phone)
    await days.open(pad)
    assert.equal(await pad.on(), false)
    await pad.today()
    await days.quietEverywhere()
    days.same()
    for (const [i, away] of [mac, phone, pad].entries()) {
      await away.offline(true)
      for (const device of days.devices) {
        if (i % 2) await device.chapter(0, i % 2)
        else await device.today()
        await write(days, device, 4)
        await days.pass(30_000)
      }
      await days.later(2 * hour)
      await away.offline(false)
      await days.pass(minute)
    }
    for (const device of days.devices) await device.today()
    await days.quietEverywhere()
    days.same()
    await days.tomorrowMorning()
  }],
}

/** A day that nobody planned. The seed decides who does what. */
export function surprise(seed: number, steps: number): Day {
  return async (days, mac, phone) => {
    const random = randomSource(seed), pick = <T>(list: readonly T[]) => list[random() % list.length]!, offline = new Set<DayDevice>(), out = new Set<DayDevice>()
    await joined(days, mac, phone)
    const all = days.devices
    for (const device of all.slice(2)) { await days.open(device); await device.on(); await device.today() }
    // A copy from now is what may come back later.
    const copied = pick(all)
    await copied.quit()
    days.keep(copied, 'old')
    await days.open(copied)
    for (let i = 0; i < steps; i++) {
      const device = pick(all), what = pick(['write', 'write', 'write', 'write', 'goOn', 'goOn', 'goOn', 'chapter', 'today', 'leave', 'back', 'swap', 'swap', 'wait', 'wait', 'hours', 'offline', 'online', 'online', 'kill', 'quit', 'off', 'old', 'fault', 'signedOut', 'signedIn', 'signedIn', 'midnight'] as const)
      days.log.push(`${device.name} ${what}`)
      if (device.away && ['write', 'goOn', 'chapter', 'today', 'off'].includes(what)) await device.back()
      switch (what) {
        case 'write': case 'goOn': {
          if (!text(device) && !device.live.editor) await device.today()
          if (device.live.editor?.readOnly) await device.today()
          const lines = [...text(device).matchAll(/w\d+(?=\n|$)/g)].map(found => found[0])
          device.to(what === 'goOn' && lines.length ? pick(lines) : undefined)
          const { value = '', selectionEnd: at = 0 } = device.live.editor ?? {}
          await device.types((what === 'goOn' ? ' ' : value && !/\s$/.test(value.slice(0, at)) ? '\n' : '') + days.phrase(1 + random() % 4))
          if (random() % 2) await days.pass(random() % 30_000)
          break
        }
        // A device that has just joined may not have the book yet.
        case 'chapter': if (device.store.projects.size) await device.chapter(0, random() % 2); break
        case 'today': await device.today(); break
        case 'leave': await device.leave(); break
        case 'back': await device.back(); break
        // Puts one down and takes the other.
        case 'swap': {
          const other = pick(all.filter(d => d !== device))
          await device.leave()
          await other.back()
          break
        }
        case 'wait': await days.pass(random() % 180_000); break
        case 'hours': await days.later((1 + random() % 40) * hour); break
        case 'midnight': await days.later(new Date(days.time).setUTCHours(23, 59, 50, 0) - days.time + (random() % 20) * 1000); break
        case 'offline': offline.add(device); await device.offline(true); break
        case 'online': offline.delete(device); await device.offline(false); break
        case 'signedOut': out.add(device); device.signedOut(true); await device.app('account'); await days.settle(); break
        case 'signedIn': if (out.delete(device)) { device.signedOut(false); await device.app('account'); await days.settle() } break
        case 'fault': days.fault(device, 'fault', [{ call: 'save', kind: pick(['lost', 'never', 'late', 'ghost', 'noReply', 'full']), stays: false }]); break
        case 'kill': await days.pass(1500); await device.kill(); await days.open(device); break
        case 'quit': await device.quit(); await days.open(device); break
        case 'off':
          await device.off()
          await device.today()
          await days.pass(random() % minute)
          if (offline.has(device)) { offline.delete(device); await device.offline(false) }
          if (out.delete(device)) device.signedOut(false)
          await device.on()
          await device.today()
          break
        case 'old':
          if (device !== copied || offline.has(device) || out.has(device)) break
          // Everything has to be in iCloud first. What was only here would be gone with it.
          await device.back()
          await days.quietEverywhere(device)
          await device.quit()
          days.putBack(device, 'old')
          await days.open(device)
      }
    }
    for (const device of all) {
      days.fault(device, 'fault', [])
      device.signedOut(false)
      await device.offline(false)
      await device.app('account')
      if (device.live.dialog) await device.press('#modal [data-action="close"]')
      if (device.away) await device.back()
      await device.today()
    }
    await all[0]!.app('late')
    // A day later nothing waits for a pause or for an answer any more.
    await days.later(25 * hour)
    for (const device of all) await device.today()
    await days.quietEverywhere()
    days.same()
    for (const device of all) days.words(device, [...days.written])
    await days.tomorrowMorning(all, [...days.written])
  }
}

/** What went wrong on each of these days. */
export async function play(names: readonly string[]) {
  const failed: string[] = []
  for (const name of names) {
    const [, seed, devices] = /^surprise (\d+) (\d)$/.exec(name) ?? []
    const [count, day] = seed ? [Number(devices), surprise(Number(seed), 40)] as const : all[name] ?? []
    assert.ok(count && day, name)
    const ends: (() => void | Promise<void>)[] = [], days = new Days(world({ after: end => { ends.push(end) } }), count), began = performance.now()
    try {
      const [mac, phone, pad] = days.devices
      await day(days, mac!, phone!, pad!)
      console.error(`ok ${name} ${Math.round((performance.now() - began) / 100) / 10}s, ${days.written.size} words${mac?.page && days.doubled(mac) ? `, ${days.doubled(mac)} of them twice` : ''}`)
    } catch (error) {
      failed.push(name)
      console.error(`FAILED ${name}\n${error instanceof Error ? error.stack ?? error.message : String(error)}\n${days.devices.map(d => `${d.name}: ${d.said.slice(-12).join(', ')} ${JSON.stringify(d.status)}`).join('\n')}\n${days.log.join(', ')}`)
    } finally {
      for (const device of days.devices) await device.kill()
      // Look at the journals and at iCloud after something went wrong.
      if (env.DAY_KEEP && failed.length) console.error(days.place.folder)
      else for (const end of ends) await end()
    }
  }
  return failed
}

if (argv[1]?.endsWith('day-run.ts')) {
  const failed = await play(argv[2] ? JSON.parse(argv[2]) as string[] : Object.keys(all))
  console.log(JSON.stringify({ failed }))
  exit(failed.length ? 1 : 0)
}
