import { createHash } from 'node:crypto'
import { readBook, readJournal, type Book } from '../src/book-content.ts'
import { binary, readPdf } from './pdf-text.ts'

// Invented text for the page layout tests, with every kind of block.
const sentence = ['The orchard had been under glass for so long that the oldest trees no longer remembered wind.',
  'She wrote the number down, crossed it out, and wrote it again more slowly.', 'Nobody told her there was a time.',
  'He showed her the cistern, the boiler with its iron door, and the long bench of unremarkable seedlings that belonged to nobody in particular.']
export const prose = (paragraphs: number) => Array.from({length:paragraphs}, (_, i) =>
  Array.from({length:1 + i * 5 % 7}, (_, n) => sentence[(i + n) % sentence.length]).join(' ')).join('\n\n')

const blocks = 'The last pane.[^a] See [the plan](https://example.org/plan).\n\n## Winter\n\n1. first\n2. second\n   - inner\n\n- [x] done\n- [ ] not yet\n\n> Quoted by nobody.\n\n' +
  '| Tree | Apples |\n|---|--:|\n| Old north | 41 |\n| Boiler side | 7 |\n\n```\n  code  here\n```\n\n***\n\nAfter the ~~storm~~ ==frost== the glass sang.\n\n[^a]: Counted *twice*.'
const hebrew = 'הפרדס היה מתחת לזכוכית זמן רב כל כך שהעצים הזקנים כבר לא זכרו את הרוח. היא כתבה את המספר, מחקה אותו וכתבה אותו שוב לאט יותר.'

export const novel = readBook({kind:'book', title:'The Glass Orchard', chapters:[
  {title:'Chapter 1: Forty-One Panes', text:prose(34)}, {title:'The Boiler', text:prose(5) + '\n\n' + blocks}, {title:'Nobody’s Bench', text:prose(21)}]})
export const rightward = readBook({kind:'book', title:'פרדס הזכוכית', chapters:[
  {title:'חורף', text:Array(24).fill(hebrew).join('\n\n')}, {title:'הדוד', text:Array(9).fill(hebrew).join('\n\n') + '\n\n- אחד\n- שניים'}]})
export const story = readBook({kind:'story', title:'Slow Sheep', chapters:[{title:'', text:prose(12)}, {title:'', text:prose(7)}]})
export const journal = readJournal('Journal', [
  {month:'November 2026', heading:'Monday, November 30th, 2026', text:prose(9)}, {month:'December 2026', heading:'Tuesday, December 1st, 2026', text:prose(4)}], 'en-US')
export const samples: Record<string, Book> = {novel, rightward, story, journal}

// Everything in the file except its dates. The streams are unpacked first,
// since another zlib may pack the same bytes differently.
export function fingerprint(file: Uint8Array) {
  const hash = createHash('sha256')
  for (const {head, bytes} of readPdf(file).objects)
    hash.update(head.replace(/D:\d{14}Z/g, '').replace(/\/Length \d+/, '') + '\n' + binary(bytes) + '\n')
  return hash.digest('hex').slice(0, 16)
}
