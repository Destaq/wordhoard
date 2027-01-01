import {positive, negative, feelings} from './lexicon/sentiment.ts'

// Reads the words of feeling in one sentence in their context. The rules are
// short enough to explain: look back from the word to the nearest word that
// denies it, through words that carry a denial along, and stop at the end of
// the clause or at a word with a meaning of its own. “She never felt really
// happy” denies happy. “She never answered his happy letter” doesn’t.
//
// A denied bad word is dropped, since “not sad” is hardly joy. A denied good
// word counts as negative only when that is what people mean by it, as in “not
// happy”, “no hope” or “can’t trust”. “He didn’t smile” is just dropped. A
// denied word never counts toward a feeling: “not happy” isn’t joy, and not
// always sadness. Irony needs more than the sentence, so nothing here tries.
const words=(text: string)=>new Set(text.trim().split(/\s+/))

export type Feeling=keyof typeof feelings
interface Entry {side: 1 | 0 | -1, feelings: Feeling[]}
const entries=new Map<string,Entry>()
for (const [set,side] of [[positive,1],[negative,-1],...Object.values(feelings).map(set=>[set,0] as const)] as const)
  for (const word of set) if (!entries.has(word)) entries.set(word,{side,feelings:[]})
for (const name of Object.keys(feelings) as Feeling[]) for (const word of feelings[name]) entries.get(word)?.feelings.push(name)

export const carriesMood=(word: string)=>entries.has(word)
export interface Mood {word: string, side: 1 | 0 | -1, feelings: Feeling[], index: number}

// Good words that say something bad when denied
const turns=words(`
  joy joyful happy happier happily happiness cheerful glad pleased pleasure delighted delightful excited excitement
  thrilled amused fun enjoy enjoyed enjoying enjoyment
  love loves loved loving adore adored devoted affection affectionate fond trust trusts trusted trusting trustworthy
  faith faithful loyal loyalty rely reliable friendship friend friends kindness kind caring cared compassion
  compassionate forgive forgave forgiven comfort comforted comforting safe secure
  good better great wonderful excellent lovely beautiful handsome pretty charming elegant graceful perfect brilliant
  fantastic pleasant nice gentle warm warmth peaceful peace calm relaxed ease contentment satisfied grateful gratitude
  lucky fortunate welcome welcomed generous generosity gracious honest honesty sincere decent fair wise clever smart
  patient patience thoughtful polite helpful help helped support supported encouraging encouraged respect respected
  proud brave courage courageous confident confidence strong strength capable healthy alive free hope hopes hopeful
  optimistic enthusiastic promising inspired funny success successful succeed succeeded win won worth worthy clean safety
  protected
`)
// Things people can run out of, lose, or have little of
const goods=words(`
  joy happiness pleasure fun enjoyment enthusiasm excitement love affection trust faith loyalty friendship friend friends
  kindness compassion comfort warmth peace calm ease contentment gratitude luck fortune honesty generosity grace wisdom
  patience help support encouragement respect pride courage confidence strength freedom hope hopes optimism inspiration
  success safety shelter relief health
`)

// A denial passes through the light words, and also through the linking ones
// unless another word of feeling stands on the way.
const light=words(`
  a an the any some all much many more most enough own same such so as too very really quite rather even ever always
  still just only half single real true proper slightest particular especially also either both again longer now once
  other another entirely altogether anywhere near not and or nor pretty little bit yet else
`)
const linking=words(`
  be been being am is are was were feel feels felt feeling look looks looked looking seem seems seemed sound sounds
  sounded become became get gets got getting grow grew stay stayed remain remained have has had having do does did done
  can could will would shall should may might must make makes made making find found think thought believe believed
  suppose imagine expect know knew known want wanted mean meant show shows showed shown give gives gave given bring
  brought take took taken seen live lived able allowed supposed going gonna easy possible dare dared
  i me my you your he him his she her it its we us our they them their this that these those there here anyone anybody
  anything everyone everybody everything someone somebody something one myself yourself himself herself itself ourselves
  themselves of in with for to on sign trace hint touch shred scrap ounce kind sort chance reason room need point way
  i'm i'd i'll i've you're you'd you'll you've he's he'd he'll she's she'd she'll it's it'd it'll we're we'd we'll we've
  they're they'd they'll they've that's there's
`)
const stops=words(`
  but yet although though because while whereas unless until till since except when whenever where why how what who whose
  whom which than before after then doubt wonder
`)
const subjects=words(`i you he she it we they i'm i'd i'll i've you're you'd you'll you've he's he'd he'll she's she'd she'll
  it's we're we'd we'll we've they're they'd they'll they've`)
const persons=words('friend friends enemy enemies darling sweetheart prisoner monster')
const articles=words('a an the this that each every another any some no my your his her its our their')
const adjectives=words(`
  sure big small hard easy cold hot close far long short late early clear certain new old dark quiet low high fast slow
  simple good bad well much awful tired sick near common likely obvious serious tough rough weird strange busy full
  empty hungry thirsty sorry drunk deep thin thick heavy plain young weak strong ill important different similar
`)

class Sentence {
  readonly words: string[]
  readonly raw: string[]
  private readonly afterQuote: boolean
  private readonly afterTitle: boolean
  private readonly gaps: string[]=[]
  constructor(text: string, raw: string[], before: string) {
    this.raw=raw
    // “Stop!” she cried. The end of the quote makes two sentences of it.
    this.afterQuote=/[!?]["”’']$/.test(before) && (/^\p{Ll}/u.test(text) || !subjects.has(raw[0]?.toLowerCase() ?? ''))
    this.afterTitle=/(?:^|\s)(?:Mr|Mrs|Ms|Dr|St)\.$/.test(before)
    // Quick notes drop the apostrophe: I dont love him.
    this.words=raw.map(s=>s.toLowerCase().replaceAll('’',"'").replace(/^(do|does|did|is|was|are|were|ca|could|would|should|have|has|had)nt$/,"$1n't"))
    let at=0
    for (const token of raw) {
      const start=text.indexOf(token,at)
      this.gaps.push(text.slice(at,start))
      at=start+token.length
    }
    this.gaps.push(text.slice(at))
  }
  get end() { return this.gaps.at(-1) ?? '' }
  word(i: number) { return this.words[i] ?? '' }
  gap(i: number) { return this.gaps[i] ?? '' }
  breaks(i: number) { return /[^\s*_~]/.test(this.gap(i)) }
  // The neighbors, unless punctuation stands between
  next(i: number, n=1) {
    for (let j=i+1;j<=i+n;j++) if (this.breaks(j)) return ''
    return this.word(i+n)
  }
  previous(i: number, n=1) {
    for (let j=i;j>i-n;j--) if (this.breaks(j)) return ''
    return this.word(i-n)
  }

  shouted(i: number) {
    for (let j=i;j>=Math.max(0,i-2);j--) if (/["”]|[,.!?…—-]['’]/.test(this.gap(j)) && !/[“‘]\s*$/.test(this.gap(j))) return true
    if (/[,:]\s*["“‘']/.test(this.gap(i+1))) return true
    return this.afterQuote && i<3
  }
  name(i: number) {
    if (!/^\p{Lu}\p{Ll}/u.test(this.raw[i] ?? '')) return false
    return i?/^(?:mr|mrs|ms|miss|dr|st)$/.test(this.word(i-1)) || !/["“‘„«:([.!?—–]/.test(this.gap(i)):this.afterTitle
  }
}

// Uses of the listed words that name no feeling and judge nothing. Each gets
// the sentence and the word’s place in it.
const colors='red orange yellow green blue purple violet pink brown white gold silver'
type Use=(s: Sentence, i: number)=>boolean
const nextIn=(list: string): Use=>{const set=words(list); return (s,i)=>set.has(s.next(i))}
const previousIn=(list: string): Use=>{const set=words(list); return (s,i)=>set.has(s.previous(i))}
const any=(...uses: Use[]): Use=>(s,i)=>uses.some(use=>use(s,i))
const describes=(word: string)=>entries.has(word) || adjectives.has(word) || /(?:ed|ful|ous|ly)$/.test(word)
const intensifies: Use=(s,i)=>describes(s.next(i)) && !articles.has(s.next(i))
const withJoy: Use=(s,i)=>/^(?:with|of|for|from)$/.test(s.next(i)) &&
  (/^(?:joy|happiness|laughter|relief|delight|laughing|pleasure)$/.test(s.next(i,2)))
const shouted: Use=(s,i)=>s.shouted(i) || s.next(i)==='out' || withJoy(s,i)
const forced: Use=(s,i)=>/^(?:forced|forcing|fake|faked|false|hollow)$/.test(articles.has(s.previous(i))?s.previous(i,2):s.previous(i))
const tearsUp=nextIn('up off at through into down open out apart away')
const kindOf: Use=(s,i)=>{
  const before=s.previous(i), after=s.next(i)
  if (after==='of') return !(/^(?:you|him|her|them|your|his|their)$/.test(s.next(i,2)) && /^(?:very|so|how|too|was|is|be|it's|that's|most|really|awfully|terribly)$/.test(before))
  return /^(?:what|which|any|some|this|that|the|same|every|each|other|another|only|in|one|two)$/.test(before) &&
    !/^(?:and|old|young|man|woman|men|women|person|people|face|eyes|words|thing|thought|to|heart|soul)$/.test(after)
}
const uses=new Map<string,Use>(Object.entries({
  pretty:intensifies, terribly:intensifies, dreadful:nextIn('lot'), awful:nextIn('lot'), horribly:intensifies,
  kind:kindOf,
  good:any(nextIn('morning afternoon evening night day god lord grief heavens gracious many while bit deal ten hour mile'),
    (s,i)=>s.previous(i)==='for' && (s.next(i)==='' || /^(?:and|this|when|after|in|now)$/.test(s.next(i))),
    (s,i)=>s.previous(i)==='as' && s.next(i)==='as'),
  better:any(previousIn("had i'd you'd he'd she'd we'd they'd you"),nextIn('not go')),
  best:previousIn('at'),
  great:nextIn('deal many number big aunt uncle grandmother grandfather britain'),
  bright:nextIn(colors), rich:nextIn(colors),
  grand:nextIn('piano total jury ma'),
  fair:any(nextIn('enough hair skin'),(s,i)=>/^(?:the|county|village|summer|book|craft)$/.test(s.previous(i)) && (/^(?:|came|opened|closed|grounds)$/.test(s.next(i)) || linking.has(s.next(i)) || stops.has(s.next(i)))),
  fun:(s,i)=>/^(?:made|make|makes|making|poke|poked|poking)$/.test(s.previous(i)),
  free:any(nextIn('hand time kick throw fall'),previousIn('for feel')),
  worth:nextIn('of'),
  respect:any(previousIn('that this one every some many'),nextIn('to')),
  thanks:nextIn('to'),
  trust:nextIn('me fund'),
  patient:(s,i)=>articles.has(s.previous(i)) && (s.next(i)==='' || linking.has(s.next(i)) || stops.has(s.next(i)) || s.next(i)==='and' || s.next(i)==='from'),
  ease:previousIn('ill'),
  heaven:nextIn('knows forbid help'),
  help:(s,i)=>/^(?:can't|cannot|couldn't|not)$/.test(s.previous(i)) && (/^(?:but|it|myself|himself|herself)$/.test(s.next(i)) || /ing$/.test(s.next(i))),
  smile:forced, smiles:forced, laugh:forced, laughter:forced,
  cried:shouted, cry:any(withJoy,(s,i)=>s.next(i)==='out' || s.next(i)==='of'), crying:any(withJoy,nextIn('out')),
  wept:withJoy, weeping:withJoy, sobbed:withJoy, sobbing:withJoy, tears:any(withJoy,tearsUp),
  mad:any(nextIn('dash scramble scientist'),(s,i)=>s.previous(i)==='like' || /^(?:go|goes|going|gone|went|driving|drive|drove)$/.test(s.previous(i))),
  bitter:nextIn('cold wind coffee chocolate taste tea beer almond almonds orange lemon'),
  raging:nextIn('river storm fire sea fever water waters'),
  rage:(s,i)=>s.previous(i)==='the' && s.previous(i,2)==='all',
  hate:(s,i)=>s.next(i)==='to' && /^(?:ask|say|interrupt|bother|trouble|admit)$/.test(s.next(i,2)),
  afraid:(s,i)=>/^(?:i'm|i|am|we're)$/.test(s.previous(i)) && (/^(?:so|not|there|there's|that's|it's|we're|you're|you'll|i've|i'm|we've)$/.test(s.next(i)) ||
    /^(?:i|we|you)$/.test(s.next(i)) && /^(?:have|must|can't|cannot|don't|haven't|didn't|couldn't)$/.test(s.next(i,2))),
  horror:nextIn('film films movie movies story stories novel novels'),
  nervous:nextIn('system'), shock:nextIn('of'), shocking:nextIn('pink'),
  spite:(s,i)=>s.previous(i)==='in' && s.next(i)==='of',
  doubt:previousIn('no beyond'),
  dead:nextIn('tired quiet silent certain sure serious straight ahead center centre end ends weight still drunk calm asleep on set easy level'),
  dying:nextIn('to for'), die:(s,i)=>s.previous(i)==='to' && s.next(i)==='for', died:nextIn('laughing'),
  kill:nextIn('time'), killing:nextIn('time'),
  hell:any(nextIn('of yes yeah no'),(s,i)=>!s.previous(i) && !s.next(i),(s,i)=>s.previous(i)==='the' && /^(?:what|who|where|why|how|when)$/.test(s.previous(i,2))),
  bloody:any(nextIn('hell fool idiot'),(s,i)=>describes(s.next(i))),
  lost:nextIn('in count track weight interest sight'), lose:nextIn('count track weight sight'), losing:nextIn('count track weight sight')
} satisfies Record<string,Use>))

// “Mad about her” is fondness and no anger. “Mad about the money” is anger.
const fondly=(s: Sentence, i: number)=>s.word(i)==='mad' && /^(?:about|for)$/.test(s.next(i)) &&
  !/^(?:|the|this|that|it|what|how|something|my|your|his|our|their|being|having|losing)$/.test(s.next(i,2))

const nt=(word: string)=>word.endsWith("n't") || word==='cannot'
const comparative=/^(?:better|worse|happier|sadder|angrier|stronger)$/
type Denial='plain' | 'inner' | 'maybe' | null

// Is the word at j a denial of the one at i? Inner denials, such as “without”
// or “stopped”, turn a denial before them around.
function denial(s: Sentence, j: number, i: number, between: string, opaque: number): Denial {
  const word=s.word(j), next=s.next(j), previous=s.previous(j), near=!opaque
  if (opaque>1 && !(/^(?:no|nobody|none)$/.test(word) || word==='nothing' && /\b(?:is|was|were|feels|felt|looked|seemed)\b/.test(between))) return null
  // He said nothing and smiled. She said no and laughed.
  if (/^(?:no|nothing|nobody|none|never)$/.test(word) && next==='and' || word==='no' && next==='one' && s.next(j,2)==='and') return null
  // Nobody is as kind as you. No one laughed louder than my father.
  if ((/^(?:no|nothing|nobody|none)$/.test(word) || word==='not' && next==='even') &&
    (/(?:^|\s)(?:as|so)$/.test(between) && s.next(i)==='as' || s.next(i,2)==='than' && /(?:er|more)$/.test(s.next(i)))) return null
  const target=s.word(i)
  // None of my friends came. They are friends all the same.
  if (persons.has(target) && /\bof (?:the|my|your|his|her|our|their)$/.test(between)) return null
  switch (word) {
    case 'without': return near && !/\b(?:i|he|she|we|they|is|was|were)\b/.test(between)?'inner':null
    case 'hardly': case 'barely': case 'scarcely':
      if (/^(?:can|could)$/.test(previous) && (comparative.test(target) || /\b(?:more|better)$/.test(between))) return null
      return near?'plain':null
    case 'rarely': case 'seldom': return near?'plain':null
    case 'neither': case 'nor': return 'plain'
    case 'less': return /^(?:|than|very|than (?:entirely|wholly|fully|completely))$/.test(between) && !/^(?:no|or|the)$/.test(previous)?'plain':null
    case 'little': case 'few': return !between && goods.has(target) && !/^(?:a|an|the|my|your|his|her|our|their|this|dear|sweet|poor|no|quite)$/.test(previous)?'plain':null
    case 'from': return near && /^(?:far|free|safe|saved|protected|protect)$/.test(previous)?'inner':null
    case 'of':
      if (!near) return null
      if (/^(?:lack|lacks|absence|devoid|empty|loss|free|short|incapable)$/.test(previous)) return 'inner'
      if (previous==='instead') return 'maybe'
      return previous==='out' && /^(?:ran|run|runs|running|fell|fallen|falling)$/.test(s.previous(j,2)) && goods.has(target)?'inner':null
    case 'lost': case 'lose': case 'loses': case 'losing': case 'lacked': case 'lacks': case 'lacking': case 'lack':
      return near && goods.has(target) && !/\bin\b/.test(between)?'inner':null
    case 'up': return near && goods.has(target) && /^(?:give|gives|gave|given|giving)$/.test(previous)?'inner':null
    case 'stop': case 'stopped': case 'stops': case 'stopping': case 'quit': case 'ceased':
      return near && next!=='to' && (target.endsWith('ing') || /\b(?:being|feeling|the)\b/.test(between))?'inner':null
    case 'prevent': case 'prevented': case 'avoid': case 'avoided': return near?'inner':null
    case 'to': {
      if (!near) return null
      if (/^(?:fail|fails|failed|failing|refuse|refuses|refused|refusing|pretend|pretended|pretending|unable)$/.test(previous)) return 'inner'
      // Too tired to be happy
      for (let n=2;n<=6 && s.previous(j,n);n++) if (s.previous(j,n)==='too') return s.previous(j,n+1)==='only'?null:'inner'
      return null
    }
    // She doubted his love.
    case 'doubt': case 'doubts': case 'doubted':
      return near && /^(?:a|an|the|that|if|whether|my|your|his|her|its|our|their|i|you|he|she|it|we|they|there)\b/.test(between) &&
        !/^(?:no|any|a|of|beyond|without|in)$/.test(previous)?'inner':null
    case 'have': return near && /^(?:should|could|would|might)$/.test(previous)?'maybe':null
    case "should've": case "could've": case "would've": return near?'maybe':null
    case 'if': case 'whether': return /^(?:know|knew|sure|certain|tell|wonder|wondered|ask|asked|doubt|doubted)$/.test(previous)?'maybe':null
    case 'wish': case 'wished': case 'wishes': return /\b(?:was|were|had|could|felt|knew|weren't|wasn't)\b/.test(between)?'plain':null
    case 'only': return previous==='if'?'plain':null
    case 'but': return previous==='anything'?'plain':null
    case 'than':
      if (previous==='rather') return 'maybe'
      if (previous==='less') return 'plain'
      if (between) return null
      for (let n=1;n<=4;n++) if (s.previous(j,n)==='more') return n===1?null:'maybe'
      return null
    case 'no': {
      if (/^(?:doubt|wonder|matter|sooner|less|mean|idea|clue|notion|i|you|he|she|we|they)$/.test(next)) return null
      if (comparative.test(between) || comparative.test(target) && near && s.next(i)!=='than' && s.next(i)) return null
      return near || /\b(?:is|was|were|are|be|been|feels|felt|looked|seemed|could|can|would|will)\b/.test(between)?'plain':null
    }
    case 'nothing': case 'nobody': case 'none':
      if (word==='nothing' && /^(?:but|if|short|less)$/.test(next)) return null
      break
    case 'never':
      // I never thought I could be this happy.
      if (next==='mind' || /^(?:thought|imagined|expected|believed|dreamed|dreamt)$/.test(next) && /\b(?:could|would|i'd|he'd|she'd|we'd|they'd)\b/.test(between)) return null
      break
    case 'not':
      if (/^(?:only|just|merely|simply|least)$/.test(next) || next==='to' && /^(?:mention|say)$/.test(s.next(j,2)) || /^(?:why|or|than|what's)$/.test(previous)) return null
      // Not much later he died. He was not a little pleased.
      if (/^(?:long|much|far)$/.test(next) && /^(?:later|after|ago|away|before)$/.test(s.next(j,2)) || next==='a' && s.next(j,2)==='little') return null
      // How could you not love him?
      if (subjects.has(previous) && /^(?:can|could)$/.test(s.previous(j,2)) && s.previous(j,3)==='how') return null
      if (previous==='if') return s.previous(j,2)==='nothing'?null:'maybe'
      break
    default:
      if (!nt(word)) return null
      if (/^(?:only|just|merely|simply)$/.test(next)) return null
      // Isn’t it lovely? Who wouldn’t love it?
      if (previous==='who' && /\?/.test(s.end) || previous==='why' && /^(?:shouldn't|wouldn't)$/.test(word)) return null
      if (/[?!]/.test(s.end) && (linking.has(next) || articles.has(next)) && (!j || s.breaks(j)) && s.next(j,2)!=='dare' && !s.words.includes('anymore')) return null
  }
  // If I hadn’t loved him, I would have left.
  for (let n=1;n<=4 && s.previous(j,n);n++) if (/^(?:if|unless)$/.test(s.previous(j,n))) return 'maybe'
  if (word==='not' && subjects.has(previous) && s.previous(j,2)==='had') return 'maybe'
  // “Never felt so happy” and “couldn’t be happier” say more, not less.
  const modal=/^(?:can't|cannot|couldn't)$/.test(word) || word==='not' && /^(?:can|could)$/.test(previous) || word==="won't" && next==='find'
  const perfect=word==='never' || /^(?:haven't|hasn't|hadn't)$/.test(word) || word==='not' && /^(?:have|has|had)$/.test(previous) || /\bever\b/.test(between)
  if (/(?:^|\s)get (?:any|enough of(?: [a-z]+)?)$/.test(between)) return null
  const changed=/\b(?:get|got|gets|made|make)\b/.test(between) && s.next(i)!=='than' && !modal
  if ((modal || perfect || word==='nothing' || word==='nobody') && !changed && (comparative.test(target) || /\b(?:more|better|worse|happier)\b/.test(between))) return null
  if (modal && /^(?:more|enough)$/.test(s.next(i,2) || s.next(i))) return null
  // I never loved anyone more. Never had I laughed like that.
  if (perfect && /^(?:more|like|as|so)$/.test(s.next(i)==='anyone' || s.next(i)==='anything'?s.next(i,2):s.next(i))) return null
  if (perfect && /(?:^|\s)(?:so|such|as|this)(?: [a-z]+)?$/.test(between) && /\b(?:been|felt|seen|known|looked|had|was)\b/.test(between)) return null
  return 'plain'
}

// The word right after a denial is its verb, unless it’s a light one. “Didn’t
// answer his happy letter” denies the answer and nothing further on.
function reaches(s: Sentence, j: number) {
  const word=s.word(j), auxiliary=/^(?:(?:do|does|did|ca|could|wo|would|should)n't|cannot)$/.test(word)
  let at=j+1
  if (auxiliary) while (light.has(s.word(at)) || s.word(at).endsWith('ly')) at++
  const own=s.word(at)
  if (word==='no' || word==='nothing' && own==='about') return true
  // He didn’t even say thanks. He didn’t say she was happy.
  if (own==='say') return s.word(at+1)==='thanks' || /^(?:(?:ca|could|would)n't|cannot)$/.test(word)
  if (own==='call') return /^(?:it|this|that|me|him|her|us|them|myself|himself|herself)$/.test(s.word(at+1))
  if (auxiliary) return entries.has(own) || /^(?:think|believe|suppose|feel|want)$/.test(own)
  return light.has(own) || linking.has(own) || entries.has(own) || own.endsWith('ly')
}

// Where an aside that ends before the word at j+1 begins, if a denial comes right before it.
function aside(s: Sentence, j: number) {
  for (let k=j;k>=Math.max(2,j-4);k--) {
    if (!s.breaks(k)) continue
    return /^\s*[,—–]\s*$/.test(s.gap(k)) && /^\s*[,—–]\s*$/.test(s.gap(j+1)) &&
      (/^(?:not|never)$/.test(s.word(k-1)) && linking.has(s.previous(k-1)) || /^(?:is|was|are|were)n't$/.test(s.word(k-1)))?k:0
  }
  return 0
}

// Returns how the word at i is denied, and the place of the word that does it.
function denied(s: Sentence, i: number): {how: 'plain' | 'inner' | 'maybe', by: number} | null {
  let held: {how: 'plain' | 'inner', by: number} | null=null
  let opaque=0, linked=false, between='', crossed=-1
  for (let j=i-1;j>=0 && i-j<=10;j--) {
    const word=s.word(j), after=s.word(j+1)
    // A comma in a list carries a denial along: never warm, clean or safe.
    if (s.breaks(j+1)) {
      // He was not, as it happens, a good driver.
      const from=aside(s,j)
      if (from && !subjects.has(after)) { j=crossed=from; continue }
    }
    if (s.breaks(j+1) && crossed!==j+1 && !(/^\s*,\s*$/.test(s.gap(j+1)) && entries.has(word) && !linked &&
      !subjects.has(after) && !persons.has(s.word(i)))) break
    const how=denial(s,j,i,between,opaque)
    if (how==='maybe') return held ?? {how,by:j}
    if (how==='plain') {
      // “Never fails to” and “didn’t refuse to” deny the denial right after them.
      if (opaque && !(held && held.by-j<=2) && !reaches(s,j)) break
      if (held?.how==='inner') return null
      // It’s not that I don’t love him.
      if (nt(word) && s.previous(j,2)==='that' && s.previous(j,3)==='not') return null
      held={how,by:j}
      if (word!=='nor') return held
      // Look for the neither before it.
      continue
    }
    if (how==='inner') {
      if (held) return held
      // Keep looking for a denial of the denial.
      held={how,by:j}
      opaque=0
      linked=false
      between=word+(between?' '+between:'')
      continue
    }
    // It doesn’t deny what is hidden, or the lovely house nobody has seen.
    if (/^(?:hide|hid|hides|hiding|hidden|conceal|concealed)$/.test(word)) break
    if (/^(?:see|seen|find|found|bring|brought|take|took|taken|notice|noticed|meet|met)$/.test(word) &&
      /^(?:the|my|your|his|her|its|our|their|that|those|these)$/.test(after) && !goods.has(s.word(i))) break
    if (stops.has(word) && !(word==='yet' && s.previous(j)==='not')) break
    if (/^(?:sure|certain)$/.test(word) && between && !/\bever\b/.test(between) && /(?:^not|n't)$/.test(s.previous(j))) return {how:'maybe',by:j-1}
    if (/^(?:know|knew|realize|realized)$/.test(word) && (subjects.has(after) || after==='that' || after==='the')) break
    if (/^(?:believe|imagine)$/.test(word) && /^(?:can't|cannot|couldn't)$/.test(s.previous(j))) break
    if (word==='and' && linked || word==='as' && subjects.has(after)) break
    if (word==='help' && uses.get('help')?.(s,j)) break
    if (after==='at' && /^look(?:s|ed|ing)?$/.test(word)) break
    if (word==='at') {
      if (j+1!==i && after!=='all') opaque++
    } else if (entries.has(word) && !persons.has(word)) {
      // Never trust a happy man. The article starts something new.
      if (linked || articles.has(after)) break
    } else if (linking.has(word)) linked=true
    else if (!light.has(word) && !word.endsWith('ly') && !nt(word)) {
      linked=true
      if (++opaque>2) break
    }
    between=word+(between?' '+between:'')
  }
  return held
}

// She trusted nobody. He was afraid of nothing. But “when she smiled nobody
// noticed” leaves the smile alone.
function towardNobody(s: Sentence, i: number) {
  let n=s.next(i)==='of'?2:1
  if (s.next(i,n)==='no' && s.next(i,n+1)==='one') n++
  else if (!/^(?:nobody|nothing)$/.test(s.next(i,n))) return false
  return /^(?:|and|or|in|on|at|there|here|now|anymore)$/.test(s.next(i,n+1))
}

// Help never came. The fear was gone.
function fades(s: Sentence, i: number) {
  if (!goods.has(s.word(i)) && !/^(?:smile|laughter|fear|anger|rage|fury|pain|grief|sorrow|sadness|panic|dread|anxiety|worry|trouble|danger)$/.test(s.word(i))) return false
  let j=i+1
  if (/^(?:is|was|were|had|has|did|would|could)$/.test(s.next(i))) j++
  const word=s.next(i,j-i)
  if (/^(?:gone|faded|died|vanished|evaporated|fled|dead)$/.test(word)) return true
  return (word==='never' || word==='not' || nt(word)) &&
    /^(?:come|came|arrive|arrived|last|lasted|exist|existed|reach|reached|return|returned|appear|appeared)$/.test(s.next(i,j-i+1))
}

// The moods at the given places in the sentence. "before" is the sentence before
// it in the paragraph, and people holds the names of the characters, for a
// Grace or Joy who opens a sentence.
export function readMood(text: string, raw: string[], places: number[], before='', people?: Set<string>): Mood[] {
  const s=new Sentence(text,raw,before), found: Mood[]=[]
  const held: {i: number, by: number, side: number, turned: boolean}[]=[]
  for (const i of places) {
    const word=s.word(i), entry=entries.get(word)
    if (!entry || uses.get(word)?.(s,i) || entry.side>=0 && (s.name(i) || people?.has(word) && /^\p{Lu}/u.test(raw[i] ?? ''))) continue
    const fond=fondly(s,i), side=fond?1:entry.side, named=fond?[]:entry.feelings
    const no=denied(s,i)
    if (no) held.push({i,by:no.by,side,turned:no.how!=='maybe' && turns.has(word)})
    else if (fades(s,i) || towardNobody(s,i)) held.push({i,by:-1,side,turned:turns.has(word)})
    else found.push({word,side,feelings:named,index:i})
  }
  const sides=new Set(held.map(({by,side})=>by+' '+side))
  for (const {i,by,side,turned} of held) {
    // Neither happy nor sad: no side wins.
    if (turned && !(by>=0 && sides.has(by+' '+-side)))
      found.push({word:s.word(i),side:-1,feelings:[],index:i})
  }
  return found
}
