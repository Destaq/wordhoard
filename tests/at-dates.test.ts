import assert from 'node:assert/strict'
import test from 'node:test'
import {dateChoices, dateLinks, dateText} from '../src/at-dates.ts'
import {renderLine} from '../src/editor.ts'
import {countWords} from '../src/journal.ts'

const us = ['en-US', 'en-GB'], today = '2026-12-26'
const days = (text: string, languages = us) => dateLinks(text, languages).map(({day, start, end}) => [text.slice(start, end), day])

test('a date written out after an @ is a link to that day', () => {
  for (const words of ['December 31, 2026', 'december 31 2026', 'Dec 31, 2026', 'Dec. 31st, 2026', '31 December 2026', '31st of December 2026',
    '31 dec 2026', '2026-12-31', '31.12.2026', '31. 12. 2026']) {
    assert.deepEqual(days(`Call @${words}, then rest.`), [['@' + words, '2026-12-31']], words)
    assert.deepEqual(days(`(@${words})`), [['@' + words, '2026-12-31']], words)
  }
  assert.deepEqual(days('@1 May 2026 and @2 May 2026.').map(([, day]) => day), ['2026-05-01', '2026-05-02'])
})

test('anything else after an @ stays as typed', () => {
  for (const text of ['me@2026-12-31', 'sam.@December 31, 2026', '@@2026-12-31', '@ December 31, 2026', '@December 31', '@today', '@friday',
    '@12/31/2026', '@2026-02-30', '@February 30, 2026', '@31 June 2026', '@0000-01-01', '@2026-12-311', '@2026-12-31-2', '@December 31, 20265',
    '@December 31, 2026th', '@2026-13-01', 'https://example.com/@2026-12-31', '@Decembers 31, 2026'])
    assert.deepEqual(days(text), [], text)
})

test('the forms of the reader’s language are links too, and are read back as the same day', () => {
  for (const [tag, words] of [['cs', '31. prosince 2026'], ['de', '31. Dezember 2026'], ['fr', '31 décembre 2026'], ['es', '31 de diciembre de 2026'],
    ['pl', '31 grudnia 2026'], ['ja', '2026年12月31日'], ['ko', '2026년 12월 31일'], ['en-GB', '31 December 2026']] as const) {
    const languages = [tag, ...us]
    assert.equal(dateText('2026-12-31', languages), words, tag)
    assert.deepEqual(days(`x @${words} y`, languages), [['@' + words, '2026-12-31']], tag)
    // English still works in a journal that has both.
    assert.deepEqual(days('@December 31, 2026', languages), [['@December 31, 2026', '2026-12-31']], tag)
  }
  assert.deepEqual(days('@31 decembre 2026', ['fr', ...us]).length, 1)
  assert.deepEqual(days('@31. prosince 2026'), [])
  // Every month of every language comes back, or falls back to 2026-01-31.
  for (const tag of ['cs', 'sk', 'fr', 'ru', 'uk', 'vi', 'hu', 'lt', 'lv', 'fi', 'el', 'tr', 'ar', 'fa', 'he', 'hi', 'th', 'eu', 'zh-TW'])
    for (let month = 1; month < 13; month++) {
      const day = `2026-${String(month).padStart(2, '0')}-07`, languages = [tag, ...us]
      assert.deepEqual(days('@' + dateText(day, languages), languages).map(([, day]) => day), [day], tag + ' ' + day)
    }
})

test('the list understands days as people type them', () => {
  const offered = (typed: string, languages = us) => dateChoices(typed, today, languages).map(c => c.day)
  assert.deepEqual(dateChoices('', today, us).map(c => [c.name, c.day]),
    [['Today', '2026-12-26'], ['Tomorrow', '2026-12-27'], ['Yesterday', '2026-12-25']])
  for (const typed of ['dec 31', 'Dec 31', 'december 31st', '31 december', '31 dec', '31st of december', 'dec. 31', '12/31', '31.12.', '31. 12.'])
    assert.deepEqual(offered(typed), ['2026-12-31', '2025-12-31'], typed)
  for (const typed of ['2026-12-31', 'december 31, 2026', '31 december 2026', '31.12.2026', '12/31/2026'])
    assert.deepEqual(offered(typed), ['2026-12-31'], typed)
  // Slashes go by the reader's own order.
  assert.deepEqual(offered('5/6/2026'), ['2026-05-06'])
  assert.deepEqual(offered('5/6/2026', ['en-GB', 'en-US']), ['2026-06-05'])
  // December 26, 2026 is a Saturday.
  assert.deepEqual(offered('friday'), ['2027-01-01', '2026-12-25'])
  assert.deepEqual(offered('next friday'), ['2027-01-01'])
  assert.deepEqual(offered('last friday'), ['2026-12-25', '2026-12-18'])
  assert.deepEqual(dateChoices('next friday', '2026-12-23', us).map(c => c.day), ['2027-01-01', '2026-12-25'])
  assert.deepEqual(offered('saturday'), ['2026-12-26', '2027-01-02', '2026-12-19'])
  assert.deepEqual(offered('jan 5'), ['2027-01-05', '2026-01-05'])
  assert.deepEqual(offered('feb 29'), ['2028-02-29', '2024-02-29'])
  // Two digits can end the year or begin it.
  for (const typed of ['12/31/26', 'dec 31 26', 'dec 31, 26', '31.12.26', '31 dec 26'])
    assert.deepEqual(offered(typed), ['2026-12-31'], typed)
  assert.deepEqual(offered('1/5/27'), ['2027-01-05'])
  assert.deepEqual(offered('12/31/2'), ['2026-12-31', '2025-12-31'])
  assert.deepEqual(offered('12/31/20'), ['2026-12-31', '2025-12-31'])
  assert.deepEqual(offered('tomorrow'), ['2026-12-27'])
  assert.deepEqual(offered('zítra', ['cs', ...us]), ['2026-12-27'])
  assert.deepEqual(offered('31. prosince', ['cs', ...us]), ['2026-12-31', '2025-12-31'])
  for (const typed of [' 5', '5', '5pm', '5 pm', '12', '17:30', '5.30', 'sam', 'mara', 'december', 'feb 30', 'example.com', '31/12/2026x'])
    assert.deepEqual(offered(typed), [], typed)
})

test('dates are drawn as links, without a change to the text, and only in prose', () => {
  const link = '<span class="link" data-day="2026-12-31" role="link">@December 31, 2026</span>'
  assert.equal(renderLine('See @December 31, 2026.').html, `See ${link}.`)
  assert.equal(renderLine('**@December 31, 2026**').html, `<strong data-d="**">${link}</strong>`)
  assert.equal(renderLine('# @December 31, 2026').html, `<span class="mk"># </span>${link}`)
  assert.doesNotMatch(renderLine('`@December 31, 2026`').html, /data-day/)
  assert.doesNotMatch(renderLine('@December 31, 2026', 'code').html, /data-day/)
  assert.doesNotMatch(renderLine('[@December 31, 2026](https://example.com)').html, /data-day/)
  assert.doesNotMatch(renderLine('\\@December 31, 2026').html, /data-day/)
  // A name in a Fountain script starts with an @.
  assert.equal(renderLine('@December 31, 2026', undefined, false).html, '@December 31, 2026')
})

test('an @ adds no word', () => {
  assert.equal(countWords('@December 31, 2026'), countWords('December 31, 2026'))
  assert.equal(countWords('See @2026-12-31 again'), countWords('See 2026-12-31 again'))
})
