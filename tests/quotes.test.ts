import assert from 'node:assert/strict'
import test from 'node:test'
import { typeset } from '../src/language.ts'
import { curl, curlText, marksFor, sameButQuotes, settled, straighten, useQuotes, type Typed } from '../src/quotes.ts'
import { findMatches } from '../src/find-text.ts'
import { searchText } from '../src/search-text.ts'

Object.defineProperty(globalThis, 'navigator', {value:{language:'en-US'}, configurable:true})
const english = marksFor(['']), czech = marksFor(['Že jsem byl jako když jeho nebo ještě. '])
const french = marksFor(['Il était avec nous sur les quais, mais elle était dans la rue. '])

// One key at a time, without ever seeing what comes next.
function typed(keys: string, use = english) {
  let text = '', last: Typed | undefined
  for (const key of keys) {
    if (last) {
      const mark = settled(last, text.slice(0, last.at), text.slice(last.at + last.mark.length) + key, use)
      if (mark) { text = text.slice(0, last.at) + mark + text.slice(last.at + last.mark.length); last.mark = mark }
    }
    const mark = /["']/.test(key) ? curl(key, text, '', use) : key
    if (/["']/.test(key)) last = {at:text.length, key, mark}
    text += mark
  }
  return text
}

const lines: [string, string][] = [
  ["The cat's here", 'The cat’s here'], ['He said "no" to me.', 'He said “no” to me.'],
  ['"Go." Then "stop!"', '“Go.” Then “stop!”'], ['("Yes," he said)', '(“Yes,” he said)'],
  [`"He said 'no' to 'em," she said.`, '“He said ‘no’ to ’em,” she said.'],
  [`"'No,' he said," she said.`, '“‘No,’ he said,” she said.'], [`'"No," he said,' she said.`, '‘“No,” he said,’ she said.'],
  ["'tis rock 'n' roll of the '90s, the dogs' tails", '’tis rock ’n’ roll of the ’90s, the dogs’ tails'],
  ["wait 'til then, 'cause I'm late", 'wait ’til then, ’cause I’m late'],
  [`He is 6'2" tall`, `He is 6'2" tall`], [`a 5" nail and a 6' plank`, `a 5" nail and a 6' plank`],
  ["in the 1990's here", 'in the 1990’s here'], ['"I am 42" he said', '“I am 42” he said'], ["'born in 1990' he said", '‘born in 1990’ he said'],
  [`"He is 6'2" tall," she said.`, `“He is 6'2" tall,” she said.`],
  ['"But—" he said—"no—" and "so"', '“But—” he said—“no—” and “so”'], ['""', '“”'], ["''", '‘’'], ['🌙 "moon"', '🌙 “moon”'],
  ["he gave 'em up in '69", 'he gave ’em up in ’69'], ["'Emma' read 'Nineteen' and '1984', 'no' '12a'", '‘Emma’ read ‘Nineteen’ and ‘1984’, ‘no’ ‘12a’'],
  [`"'Twasn't me, 'tisn't so, 'twouldn't do, 'twould." "'Fraid so." "'Nough said." "'Course."`,
    '“’Twasn’t me, ’tisn’t so, ’twouldn’t do, ’twould.” “’Fraid so.” “’Nough said.” “’Course.”'],
  [`"Tell 'im. 'Ow's 'er mum? 'Er indoors. 'Ello."`, '“Tell ’im. ’Ow’s ’er mum? ’Er indoors. ’Ello.”'],
  ["'Er, no,' he said. 'Ow!'", '‘Er, no,’ he said. ‘Ow!’'],
  ['"sea"/"see" and \'a\'/\'b\'', '“sea”/“see” and ‘a’/‘b’'],
]
test('each quote is right as it is typed, or as soon as the next letters show what it is', () => {
  for (const [keys, text] of lines) assert.equal(typed(keys), text)
  assert.equal(typed(`"Ahoj," řekl. "Je to 'dobré'?"`, czech), '„Ahoj,“ řekl. „Je to ‚dobré‘?“')
  // So many words start with n that this one waits for the next letter.
  assert.equal(typed("rock 'n"), 'rock ‘n')
  // Im is a word of its own in German.
  assert.equal(typed(`"Er rief: 'Im Haus!'"`, marksFor(['Der Mann und die Frau, das ist nicht so. '])), '„Er rief: ‚Im Haus!‘“')
  // An apostrophe is the same in every language.
  assert.equal(typed(`'Nech O'Neila být'`, czech), '‚Nech O’Neila být‘')
  assert.equal(typed(`"Bonjour" et "l'eau" ou "oui "`, french), '«\xa0Bonjour\xa0» et «\xa0l’eau\xa0» ou «\xa0oui »')
})

test('a whole phrase comes out as it would when typed', () => {
  for (const [keys, text] of lines) assert.equal(curlText(keys, '', '', english), text)
  assert.equal(curlText('"no"', 'He said ', '.', english), '“no”')
  assert.equal(curlText('"', 'He said “no', ' to me', english), '”')
  assert.equal(curlText("'", 'the cat', 's here', english), '’')
  // Text in another language keeps its own closing mark.
  assert.equal(curlText('"', 'He read „Ahoj', '', english), '“')
  assert.equal(curlText('"', '“Ahoj', '', czech), '”')
  assert.equal(curlText('" a "', '„Ahoj', '', czech), '“ a „')
})

test('a Markdown marker that isn’t closed yet doesn’t turn a quote around', () => {
  for (const marker of ['*', '_', '**', '~~', '==', '***']) {
    assert.equal(typed(marker + '"Go,"'), marker + '“Go,”')
    assert.equal(typed(`He read (${marker}'Emma'`), `He read (${marker}‘Emma’`)
    assert.equal(typed(`"He read ${marker}'Emma'`), `“He read ${marker}‘Emma’`)
    assert.equal(typed(`"No ${marker}Go"`), `“No ${marker}Go”`)
  }
})

test('typing agrees with the quotes in an exported book, which leaves them as they are', () => {
  for (const [keys, text] of lines) if (!/\d['"]|—"|\//.test(keys)) {
    assert.deepEqual(typeset([keys], 'en-US'), [text])
    assert.deepEqual(typeset([text], 'en-US'), [text])
  }
})

test('the Mac chooses the marks, and nothing changes before it answers', () => {
  useQuotes({on:true, marks:{en:['«', '»', '‹', '›'], cs:['a', 'b', 'c', 'd'], de:3}})
  assert.deepEqual(marksFor(['']).slice(0, 4), ['«', '»', '‹', '›'])
  assert.deepEqual(marksFor(['Že jsem byl jako když jeho nebo ještě. ']), czech)
  assert.equal(typed(`"She said 'no' and can't."`, marksFor([''])), '«She said ‹no› and can’t.»')
  useQuotes(undefined)
  assert.deepEqual(marksFor(['']), english)
})

test('a correction that only changes the quotes is told from a real one', () => {
  for (const [a, b, same] of [["cat's", 'cat’s', true], ['"', '“', true], ['dont', 'don’t', false], ['cat', 'cat', false], ["cat's", 'cats', false]] as const)
    assert.equal(sameButQuotes(a, b), same)
  assert.equal(straighten('„It’s,“ “she” ‘said’ ‚no‘'), `"It's," "she" 'said' 'no'`)
})

test('Find treats straight and curly quotes alike beside words, but not on their own', () => {
  const view = searchText(`"Go," said the cat's “owner”. ‘Yes’`)
  const found = (query: string) => findMatches(view, query).map(m => view.text.slice(m.from, m.to))
  assert.deepEqual(found('“Go'), ['"Go'])
  assert.deepEqual(found('"owner"'), ['“owner”'])
  assert.deepEqual(found('cat’s'), ["cat's"])
  assert.deepEqual(found("'yes'"), ['‘Yes’'])
  assert.deepEqual(found('"'), ['"', '"'])
  assert.deepEqual(found('“'), ['“'])
})

test('a quotation needs no space before it in Chinese, Japanese and Thai', () => {
  for (const [keys, text] of [
    [`他说"你好"。然后她走了。`, '他说“你好”。然后她走了。'], [`他说:"你好。""再见。"`, '他说:“你好。”“再见。”'], [`他说："你好。"她说："再见。"`, '他说：“你好。”她说：“再见。”'],
    [`彼は"すごい"と言った。`, '彼は“すごい”と言った。'], [`彼は'すごい'と言った。`, '彼は‘すごい’と言った。'], [`เขาพูดว่า"สวัสดี"แล้วไป`, 'เขาพูดว่า“สวัสดี”แล้วไป'],
    [`小明's book`, '小明’s book'],
  ] as const) {
    assert.equal(curlText(keys, '', '', marksFor([keys])), text)
    assert.equal(typed(keys, english), text)
  }
})
