import {STOPWORDS} from './flow/nlp-wordlists.ts'
import {
  women, men, nicknames, looseNicknames, maleTitles, femaleTitles, otherTitles, givenTitles, familyNames, parents,
  epithets, roles, endearments, particles, suffixes, notPeople, openers, ordinaryNames, places, placeEndings,
  placeStarts, surnameEndings, households, personVerbs, towardPeople, bodyAndKin, insidePlaces, towardPlaces, notSpeakers
} from './lexicon/names.ts'
import {pastVerbs, presentVerbs} from './lexicon/prose.ts'
import {proseLines, type ChapterProse} from './scenes.ts'
import {scriptRows} from './script.ts'
import type {CastEdit} from './types.ts'

// Finds the people in a manuscript in three passes. Read every run of
// capitalized words and note how the text uses it, then link the forms that
// belong to one person, and last keep the ones that behave like people.
export interface NameLine {
  text: string
  index: number
  // Headings and cues are capitalized anyway, so they prove less, or more.
  kind?: 'heading' | 'cue' | 'skip' | undefined
}
export interface Mention { start: number, end: number, name: string, form: string }
export interface Person { name: string, count: number, forms: [form: string, count: number][] }
// The names on each line of a part, keyed by the line's offset. Positions are
// relative to the line and in text order.
export type Mentions = Map<number,Mention[]>

type Gender = 'm' | 'f' | ''
interface Token {
  text: string, word: string, key: string, start: number, end: number
  // The text between the previous word and this one.
  gap: string, weak: boolean, possessive: boolean, caps: boolean, capital: boolean
}
interface Sighting { part: number, line: number, start: number, end: number, strong: boolean, cued: boolean }
interface Form {
  key: string
  text: string
  spellings: Map<string,number>
  names: string[]
  titles: string[]
  gender: Gender
  age: '' | 'old' | 'young'
  epithet: string
  role: string
  suffix: string
  nick: string
  land: boolean
  single: boolean
  seen: Sighting[]
  strong: number
  person: number
  // Uses with a verb only a person does.
  firm: number
  place: number
  thing: number
  cue: boolean
}

const wordPattern=/[\p{L}][\p{L}\p{M}]*(?:['’‐‑-]\p{L}[\p{L}\p{M}]*)*/gu
const ending=/['’](?:s|d|ll|ve|re|m)$/i
const lowerName=/^(?:d|l|al|el|ul|an|ad|ibn|bin)['’‐‑-]\p{Lu}/u
const opening=/[“‘„«]|(?:^|[\s([{—–-])["'][([]*$/
const fold=(s: string)=>s.toLowerCase().replace(/[’ʼ]/g,"'").replace(/[‐‑]/g,'-')
const plainForm=(s: string)=>fold(s).replace(/[.“”"«»„]/g,'').replace(/\s+/g,' ').trim()
const isTitle=(key: string)=>maleTitles.has(key) || femaleTitles.has(key) || otherTitles.has(key)
const isGiven=(key: string)=>women.has(key) || men.has(key)
const titleGender=(key: string): Gender=>maleTitles.has(key)?'m':femaleTitles.has(key)?'f':''
function nameGender(key: string): Gender {
  const [first='']=isGiven(key)?[key]:key.split('-')
  return women.has(first) && !men.has(first) ? 'f' : men.has(first) && !women.has(first) ? 'm' : ''
}
const sameNames=new Map<string,Set<string>>()
for (const group of nicknames) {
  const [full='']=group
  // Spellings such as Catherine and Katherine share one line.
  for (const word of group) {
    const known=sameNames.get(word) ?? new Set<string>()
    for (const other of word===full?group:[full,...group.filter(w=>w.length>4)]) if (other!==word) known.add(other)
    sameNames.set(word,known)
  }
}
const nicknameOf=(a: string, b: string)=>!!sameNames.get(a)?.has(b) || !!sameNames.get(b)?.has(a)
// Nell and Nellie, Dan and Danny
const short=(word: string)=>word.replace(/(?:ie|ey|y)$/,'').replace(/(.)\1$/,'$1')
const diminutive=(a: string, b: string)=>a.length>2 && b.length>2 && short(a)===short(b)
const patronymic=/(?:ovich|evich|ovna|evna|ichna)$/
// "Called Mara" opens many a diary.
const action=(key: string)=>pastVerbs.has(key) || personVerbs.has(key) || towardPeople.has(key) || key.length>4 && /[^e]ed$/.test(key)
// In March Mara left, but the March Hare stayed.
const months=new Set('january february march april june july august september october november december'.split(' '))
const common=(key: string)=>STOPWORDS.has(key) || openers.has(key)
const capitalize=(s: string)=>s.toLowerCase().replace(/(?<![\p{L}\p{M}])\p{L}/gu,letter=>letter.toUpperCase())
  .replace(/\bMc(\p{L})/gu,(_,letter: string)=>'Mc'+letter.toUpperCase())

function tokenize(text: string) {
  const tokens: Token[]=[]
  let end=0
  for (const match of text.matchAll(wordPattern)) {
    const raw=match[0], start=match.index, gap=text.slice(end,start)
    const first=raw.charAt(0)
    const capital=first!==first.toLowerCase() || lowerName.test(raw)
    let word=raw
    let possessive=false
    if (capital) {
      word=raw.replace(ending,'')
      possessive=/['’]s$/i.test(raw) || (/s$/i.test(raw) && /^['’](?!\p{L})/u.test(text.slice(start+raw.length)))
    }
    const previous=tokens.at(-1)
    const abbreviation=previous && /^\.\s/.test(gap) && (previous.word.length===1 && previous.capital && previous.key!=='i' ||
      previous.word.length<5 && (isTitle(previous.key) || previous.key==='mt') && !/^(?:sir|king|lady|lord|miss|aunt|pope|papa|mama|dame|nana)$/.test(previous.key))
    const weak=!previous || opening.test(gap) || !abbreviation && /[.!?…:;](?!\p{L})/u.test(gap) || /[*•]/.test(gap)
    tokens.push({text:raw,word,key:fold(word),start,end:start+word.length,gap,weak,possessive,capital,
      caps:word.length>1 && word===word.toUpperCase() && word!==word.toLowerCase()})
    end=start+raw.length
  }
  return tokens
}

const joined=(t: Token | undefined, previous: Token)=>!!t && !previous.possessive &&
  (/^\s{1,2}$/.test(t.gap) || /^\. ?$/.test(t.gap) && !t.weak || t.gap==='.' && previous.word.length===1)

// A name is a run of capitalized words. "van der" or "of" can sit inside it.
function nameEnd(tokens: Token[], from: number) {
  let i=from+1
  for (;;) {
    const last=tokens[i-1], next=tokens[i]
    if (!last || !joined(next,last) || !next) return i
    if (next.capital && !next.caps || next.caps && (next.word.length===1 || suffixes.has(next.key))) { i++; continue }
    // Skip up to three particles, then require another capital.
    let j=i
    while (j<i+3 && particles.has(tokens[j]?.word ?? '') && joined(tokens[j+1],tokens[j] ?? last)) j++
    const after=tokens[j]
    if (j>i && after?.capital && !after.caps) { i=j+1; continue }
    const owner=tokens[i+1], far=tokens[i+2]
    if (next.word==='of' && (roles.has(last.key) || isTitle(last.key) || isGiven(last.key))) {
      if (owner?.capital && !owner.caps && joined(owner,next)) { i+=2; continue }
      if (owner?.word==='the' && far?.capital && !far.caps && joined(owner,next) && joined(far,owner) && !isGiven(last.key)) { i+=3; continue }
    }
    // Aldric the Bold, but not "gave Mara the Bible".
    if (next.word==='the' && i===from+1 && owner?.capital && !owner.caps && joined(owner,next) && !owner.possessive &&
        !notPeople.has(owner.key) && !placeEndings.has(owner.key) && !isTitle(last.key)) { i+=2; continue }
    return i
  }
}

// Robert “Bobby” Kincaid
function quotedNick(tokens: Token[], i: number, text: string) {
  const first=tokens[i], nick=tokens[i+1], last=tokens[i+2]
  if (!first || !nick?.capital || !last?.capital || last.caps) return
  return /^ [“‘"'(]$/.test(nick.gap) && /^[”’"')] $/.test(last.gap) && text.slice(nick.start,nick.end)===nick.word ? nick : undefined
}

export function findNames(parts: readonly NameLine[][], edits: readonly CastEdit[]=[]): Mentions[] {
  const forms=new Map<string,Form>()
  const lower=new Map<string,number>(), capitals=new Map<string,number>()
  const together=new Set<string>()
  const shouts: {part: number, line: number, tokens: Token[]}[]=[]
  const plurals: {token: Token, at: Sighting}[]=[]
  const openings: {form: Form, at: Sighting, rest: Token[]}[]=[]

  function sight(tokens: Token[], at: Omit<Sighting,'start' | 'end'>, nick='', cue=false): Form | undefined {
    const spelled=(cue?tokens.map(t=>({...t,word:capitalize(t.word)})):tokens)
    const [first]=tokens, last=tokens.at(-1)
    if (!first || !last) return
    let names: string[]=[]
    const titles: string[]=[]
    let age: Form['age']='', epithet='', role='', suffix='', gender: Gender='', land=false, i=0
    // Peel off titles and epithets as long as something follows them.
    while (i<tokens.length-1) {
      const key=tokens[i]?.key ?? '', next=tokens[i+1]?.key ?? ''
      if (isTitle(key)) {
        titles.push(key)
        gender||=titleGender(key)
        if (next==='of') { land=true; i++; break }
      } else if (epithets.has(key) && !(isGiven(next)===false && tokens.length===2 && surnameEndings.has(next))) {
        if (/^(?:old|ol'|ole)$/.test(key)) age='old'
        else if (key==='young' || key==='little') age='young'
        else epithet=key
        if (roles.has(next)) {
          role=key+' '+next
          gender=roles.get(next)==='m'?'m':roles.get(next)==='f'?'f':gender
          i++
        }
      } else break
      i++
    }
    let keys=tokens.slice(i).map(t=>t.key)
    if (land) {
      names=[titles.join(' ')+' of '+keys.join(' ')]
      keys=[]
    }
    const the=keys.indexOf('the'), of=keys.indexOf('of')
    if (of>0 && roles.has(keys[of-1] ?? '')) { names=[keys.join(' ')]; keys=[]; land=true }
    else if (the>0) keys=keys.slice(0,the)
    else if (of>0) {
      if (keys.length>2 && !isGiven(keys[0] ?? '')) { names=[keys.join(' ')]; keys=[]; land=true }
      else keys=keys.slice(0,of)
    }
    if (suffixes.has(keys.at(-1) ?? '') && keys.length>1) suffix=keys.pop() ?? ''
    // Particles belong to the surname: van der Berg.
    for (let j=0;j<keys.length;j++) {
      let word=keys[j] ?? ''
      while (tokens[i+j]?.capital===false && j<keys.length-1) word+=' '+keys[++j]
      names.push(word)
    }
    if (names.length>1 && particles.has(names[0] ?? '') && !isGiven(names[0] ?? '')) names=[names.join(' ')]
    // Van der Berg at the start of a sentence.
    if (!names.length && !role) return
    const text=spelled.map((t,j)=>(j?/^\./.test(t.gap)?t.gap:' ':'')+t.word).join('')+(/^(?:jr|sr)$/.test(suffix)?'.':'')
    const key=plainForm(text)
    let form=forms.get(key)
    if (!form) {
      const given=names.length>1 || titles.some(t=>givenTitles.has(t)) || !titles.length ? nameGender(names[0] ?? '') : ''
      forms.set(key,form={key,text,spellings:new Map(),names,titles:role?[...titles,role]:titles,gender:gender || given,age,
        epithet,role,suffix,nick,land,single:tokens.length===1,seen:[],strong:0,person:0,firm:0,place:0,thing:0,cue:false})
    }
    form.nick||=nick
    if (!cue) form.spellings.set(text,(form.spellings.get(text) ?? 0)+1)
    // A title is only written before a name.
    const sighting={...at,strong:at.strong || (titles.length>0 || !!role) && names.length>0 && !land,start:first.start,end:last.end}
    form.seen.push(sighting)
    if (sighting.strong) form.strong++
    return form
  }

  for (const [part,lines] of parts.entries()) for (const [line,{text,kind}] of lines.entries()) {
    if (kind==='skip') continue
    if (kind==='cue') {
      const cue=text.replace(/^@/,'').replace(/\([^()]*\)?/g,s=>' '.repeat(s.length))
      for (const segment of cue.matchAll(/(?:(?!\b(?:AND|&)\b)[^/&,])+/g)) {
        const words=tokenize(segment[0]).filter(t=>t.word.length>1 || !/^['’]/.test(t.gap)).map(t=>({...t,start:t.start+segment.index,end:t.end+segment.index}))
        const first=words[0], last=words.at(-1)
        if (!first || !last || words.length>5 || notSpeakers.has(first.key) && !isTitle(first.key)) continue
        // Two cops keep their numbers.
        const digits=/^\s*#?(\d+)/.exec(segment[0].slice(last.end-segment.index))
        if (digits) words.push({...last,word:digits[1] ?? '',key:digits[1] ?? '',gap:' ',start:last.end,end:last.end+digits[0].length})
        const form=sight(words,{part,line,strong:true,cued:true},'',true)
        if (form) { form.cue=true; form.person+=4 }
      }
      continue
    }
    const tokens=tokenize(text)
    // In title case every word is a capital.
    const words=tokens.filter(t=>t.word.length>3)
    const heading=kind==='heading' || words.length>1 && words.every(t=>t.capital) && !/[.!?,”"]\s*$/.test(text) && !/^\s*[“"]/.test(text)
    let shouted=false
    for (let i=0;i<tokens.length;i++) {
      const t=tokens[i]
      if (!t) break
      if (!t.capital) {
        lower.set(t.key,(lower.get(t.key) ?? 0)+1)
        continue
      }
      if (t.caps && t.key!=='i') { shouted=true; continue }
      if (t.word.length===1 && !/^\. ?$/.test(tokens[i+1]?.gap ?? '')) continue
      const nick=quotedNick(tokens,i,text)
      let stop=nick?nameEnd(tokens,i+2):nameEnd(tokens,i)
      let run=tokens.slice(i,stop)
      if (nick) run=run.filter(word=>word!==nick)
      const next=stop
      for (const word of run) if (word.capital) capitals.set(word.key,(capitals.get(word.key) ?? 0)+1)
      const before=tokens[i-1]
      i=stop-1
      // "The Night Garden" is a title, and so is everything up to its end.
      if (!t.weak && /^(?:the|a|an)$/.test(t.key)) {
        const and=tokens[next]
        if (and && /^(?:and|or|of|in|on|to)$/.test(and.key) && tokens[next+1]?.gap===' ') {
          let j=next+1
          while (tokens[j]?.key==='the' || tokens[j]?.key==='a') j++
          if (tokens[j]?.capital) i=nameEnd(tokens,j)-1
        }
        continue
      }
      // Drop ordinary words around the name, then see what is left.
      const skipped=(word: Token,j: number)=>endearments.has(word.key) && !(j===run.length-1 && isGiven(word.key)) ||
        word.weak && j===0 && run.length>1 && !isGiven(word.key) && action(word.key) ||
        word.weak && j===0 && common(word.key) && !isTitle(word.key) && !ordinaryNames.has(word.key) &&
          !(epithets.has(word.key) && run.length>1) && !roles.has(word.key)
      while (run.length && run[0] && skipped(run[0],0)) run=run.slice(1)
      const realm=run.findIndex(word=>word.key==='of')
      const calendar=run.findIndex((word,j)=>(realm<0 || j<realm) && !(j===0 && months.has(word.key) && run.length>1) && notPeople.has(word.key) && !((word.key==='christian' || isTitle(word.key)) && run.length>1) && !suffixes.has(word.key))
      if (calendar>=0) {
        const address=run.some(word=>placeEndings.has(word.key) || placeStarts.has(word.key))
        run=address?[]:calendar?run.slice(0,calendar):run.slice(1)
        if (run.some(word=>notPeople.has(word.key) && !months.has(word.key))) run=[]
      }
      const first=run[0], last=run.at(-1)
      if (!first || !last) continue
      const moved=first!==t
      const following=tokens[next], ahead=/^\s$/.test(following?.gap ?? '')?following?.key ?? '':''
      const previous=moved?tokens[tokens.indexOf(first)-1]:before
      const direct=/^\s+$/.test(first.gap)?previous?.key ?? '':''
      const earlier=direct?tokens[tokens.indexOf(first)-2]?.key ?? '':''
      const tail=text.slice(last.end,last.end+3)
      const strong=!first.weak && !heading
      const at: Omit<Sighting,'start' | 'end'>={part,line,strong,cued:false}
      // Addresses, inns and offices.
      const start=first.key, end=last.key, several=run.length>1
      const surname=several && surnameEndings.has(end) && (isGiven(start) || isTitle(start) || start.length===1) && direct!=='the' && !insidePlaces.has(direct)
      if (several && (placeEndings.has(end) && !surname && !isTitle(start) || placeStarts.has(start) && !(isTitle(start) && !placeEndings.has(end) && start!=='mt') ||
          run.some((word,j)=>placeEndings.has(word.key) && run[j+1]?.key==='of') || placeEndings.has(end) && !surname ||
          places.has(run.map(w=>w.key).join(' ')))) continue
      if (last.possessive && following?.capital && /^\s$/.test(following.gap.slice(-1)) && placeEndings.has(following.key)) continue
      if (!several && (common(start) && !ordinaryNames.has(start) || isTitle(start) && !familyNames.has(start) && !parents.has(start) && !isGiven(start) ||
          epithets.has(start) || roles.has(start) && start!=='kid' && !strong)) continue
      if (/^(?:the|a|an|this|that|these|those|another|every|two|both)$/.test(direct) && (households.has(ahead) || start!==end && end.endsWith('s') && direct==='the' && isTitle(start)===false && !isGiven(start) && !tail.startsWith("'") && !last.possessive && placeEndings.has(end))) continue
      if (!several && /^(?:the|two|both|those|these|all)$/.test(direct) && start.endsWith('s') && !last.possessive) {
        plurals.push({token:first,at:{...at,start:first.start,end:last.end}})
        continue
      }
      const form=sight(run,at,nick?.key)
      if (!form) continue
      const sighting=form.seen.at(-1)
      // Read the words on both sides. A spoken name is often set off by a comma.
      let person=0
      if (!heading) {
        const within=insidePlaces.has(direct) || towardPlaces.has(direct)
        if (ahead && !last.possessive && !within) {
          if (personVerbs.has(ahead)) { person+=2; form.firm++ }
          else if (/^(?:had|was|has|is|will|can)$/.test(ahead)) person+=.4
          else if (/^(?:didn't|doesn't|couldn't|wouldn't|did|never|could|would)$/.test(ahead)) person+=.8
          else if (ahead.length>3 && ahead.endsWith('ed') || pastVerbs.has(ahead) || presentVerbs.has(ahead)) person+=.8
          // "Mara also said"
          else if (ahead.endsWith('ly') && personVerbs.has(tokens[next+1]?.key ?? '')) person+=1.5
        }
        if (last.possessive) person+=bodyAndKin.has(following?.key ?? '')?1.6:.4
        if (towardPeople.has(direct) && !(direct==='and' && !several)) person+=/^(?:said|asked|told|answered|replied|whispered|shouted|muttered|murmured)$/.test(direct)?2:.9
        else if (/^(?:with|between|than)$/.test(direct)) person+=.7
        else if (/^(?:to|at|from|for|by)$/.test(direct) && (personVerbs.has(earlier) || towardPeople.has(earlier) || /^(?:next|close|spoke|talked|happened|belonged|nodding|talking|speaking|turning|looking)$/.test(earlier))) person+=1
        if (/, $/.test(first.gap) && /^[.!?…,—”"]/.test(tail) && /[”"’]/.test(text.slice(last.end)) && !/^,? and\b/.test(tail)) person+=.9
        if (first.weak && /^,\s/.test(tail) && opening.test(first.gap)) person+=1
        if (/^(?:is|was|of)$/.test(direct) && earlier==='name') person+=2
        // Ada, Bruno and Celia
        const listed=(other: Token | undefined, between: string | undefined)=>!!other?.capital && isGiven(other.key) && !places.has(other.key) && /^,? $/.test(between ?? '')
        if (listed(previous,first.gap) || listed(following,following?.gap)) person+=.7
        if (/^, who\b/.test(text.slice(last.end,last.end+6))) person+=1
        if (/^\s*$/.test(text.slice(0,first.start)) && /^:\s/.test(tail)) { person+=1.6; form.cue=true }
        if (insidePlaces.has(direct) && !last.possessive) form.place+=1
        else if (towardPlaces.has(direct) && !last.possessive && person<1) form.place+=.35
        if (/^(?:the|a|an|this|our|my|his|her|their|your)$/.test(direct)) form.thing++
        if (sighting && person>=.8) sighting.cued=true
        // A name that only opens sentences needs a verb that needs a person.
        if (strong || person>=1.5 || !common(start)) form.person+=person
        if (strong) form.person+=.3
      }
      // Mr. and Mrs. Pell are two people.
      if (titleGender(start) && direct==='and' && titleGender(earlier) && previous) {
        const partner=tokens[tokens.indexOf(previous)-1]
        if (partner?.capital && run.length>1) {
          const other=sight([partner,...run.slice(1)],at)
          if (other) { other.person+=.5; const seen=other.seen.at(-1); if (seen) { seen.start=partner.start; seen.end=partner.end } }
        }
      }
      if (following?.key==='and' && /^,? $/.test(following.gap)) {
        const other=tokens[next+1]
        if (other?.capital && !other.weak && other.gap===' ') {
          const key=plainForm(tokens.slice(next+1,nameEnd(tokens,next+1)).map(x=>x.word).join(' '))
          together.add(form.key+'|'+key).add(key+'|'+form.key)
        }
      }
      if (several && sighting && !isTitle(start) && (first.weak && !isGiven(start) && !epithets.has(start) || places.has(start) ||
          months.has(start) || start===run[1]?.key)) openings.push({form,at:sighting,rest:run.slice(1)})
    }
    if (shouted) shouts.push({part,line,tokens})
  }

  // "Rain Carver couldn't stand", "In Vienna Ivo bought a map": when the rest
  // is a name elsewhere, the first word was only the word before it.
  for (const {form,at,rest} of openings) {
    const [first='',second='']=form.key.split(' ')
    const known=forms.get(plainForm(rest.map(t=>t.word).join(' ')))
    const month=months.has(first) && form.seen.length<2
    if (first!==second && !month && (!known || known===form || !(places.has(first) || months.has(first)) &&
        (form.strong>0 || !lower.get(first)))) continue
    const other=sight(rest,{part:at.part,line:at.line,strong:true,cued:at.cued})
    if (!other) continue
    other.person+=form.person/form.seen.length
    form.seen.splice(form.seen.indexOf(at),1)
    if (first===second) other.seen.push({...at,end:at.start+first.length})
    if (!form.seen.length) forms.delete(form.key)
  }

  // A script introduces people in capitals: MARA VOSS drags a net.
  for (const {part,line,tokens} of shouts) if (parts[part]?.some(l=>l.kind==='cue')) for (let i=0;i<tokens.length;i++) {
    let end=i
    while (end<i+5 && tokens[end]?.caps && (end===i || joined(tokens[end],tokens[end-1] ?? tokens[end] as Token))) end++
    const run=tokens.slice(i,end), first=run[0], last=run.at(-1)
    if (!first || !last || run.length<2) continue
    i=end-1
    if ((forms.has(first.key) || forms.has(last.key)) && !forms.has(plainForm(run.map(t=>t.word).join(' '))))
      sight(run,{part,line,strong:true,cued:true},'',true)?.seen.pop()
  }

  // “CARVER!” is a way of calling someone.
  for (const {tokens} of shouts) for (const [i,t] of tokens.entries()) {
    const form=t.caps && !t.possessive ? forms.get(t.key) : undefined
    if (form && (opening.test(t.gap) || /, $/.test(t.gap)) && /^\s*[,!?.—]/.test(tokens[i+1]?.gap ?? '!')) form.person+=1
  }

  // How often a word is a name when it isn't the first in its sentence.
  function certainty(form: Form) {
    const [word='']=form.names
    if (!form.single) return 1
    if (common(word)) return .1
    const n=lower.get(word) ?? 0
    return form.strong+n?form.strong/(form.strong+n):ordinaryNames.has(word)?0:1
  }

  interface Group {
    forms: Form[], given: string, middle: string[], surname: string, any: string, nick: string
    gender: Gender, age: Form['age'], suffix: string, married: string, titles: Set<string>
  }
  const groups: Group[]=[]
  const alone=new Set(edits.filter(([a,b])=>plainForm(a)===plainForm(b)).map(([a])=>plainForm(a)))
  const count=(group: Group)=>group.forms.reduce((n,f)=>n+f.seen.length,0)
  const marriage=(form: Form)=>form.titles.find(t=>t==='mrs' || t==='miss') ?? ''
  function start(form: Form) {
    const names=form.land?[]:form.names, two=names.length>1
    groups.push({forms:[form],given:two?names[0] ?? '':'',middle:names.slice(1,-1),surname:two?names.at(-1) ?? '':'',
      any:two?'':form.land?form.names[0] ?? '':names[0] ?? '',nick:form.nick,gender:form.gender,age:form.age,suffix:form.suffix,
      married:marriage(form),titles:new Set(form.titles)})
  }
  function link(group: Group, form: Form) {
    group.forms.push(form)
    group.gender||=form.gender
    group.age||=form.age
    group.suffix||=form.suffix
    group.married||=marriage(form)
    group.nick||=form.nick
    for (const title of form.titles) group.titles.add(title)
  }
  const initial=(a: string, b: string)=>a.length===1 && b.startsWith(a) || b.length===1 && a.startsWith(b)
  const sameGiven=(a: string, b: string)=>a===b || initial(a,b) || nicknameOf(a,b)
  function compatible(group: Group, form: Form) {
    return !(group.gender && form.gender && group.gender!==form.gender) && !(group.age && form.age && group.age!==form.age) &&
      !(group.suffix && form.suffix && group.suffix!==form.suffix) && !(marriage(form) && group.married && marriage(form)!==group.married) &&
      !group.forms.some(other=>together.has(other.key+'|'+form.key) || alone.has(other.key))
  }
  // Someone the text also calls by a given name alone rarely goes by the
  // surname as well, so "Boyle" is the sergeant and not his daughter Katie.
  const calledByGiven=(group: Group)=>!!group.given && [...forms.values()].some(form=>form.names.length===1 && !form.land &&
    (!form.titles.length || form.titles.some(t=>givenTitles.has(t))) && form.names[0]!==group.surname && sameGiven(group.given,form.names[0] ?? ''))
  function choose(list: Group[]) {
    if (list.length<2) return list[0]
    const named=list.filter(group=>!calledByGiven(group))
    if (named.length===1) return named[0]
    const [first,second]=[...list].sort((a,b)=>count(b)-count(a))
    return first && second && count(first)>=4*count(second) ? first : undefined
  }
  const ordered=[...forms.values()].sort((a,b)=>b.names.length-a.names.length || b.seen.length-a.seen.length)
  const full=ordered.filter(f=>f.names.length>1 && !f.land)
  const lone=ordered.filter(f=>f.names.length===1 && !f.land)
  // Full names first. Middle names and initials can come and go.
  for (const form of full) {
    const given=form.names[0] ?? '', surname=form.names.at(-1) ?? ''
    const known=alone.has(form.key)?[]:groups.filter(group=>compatible(group,form) && sameGiven(group.given,given) &&
      (group.surname===surname || patronymic.test(surname) && group.middle.includes(surname)))
    const exact=known.filter(group=>group.given===given)
    const match=exact.length===1?exact[0]:known.length===1?known[0]:undefined
    if (match) link(match,form)
    else start(form)
  }
  const unclear=new Set<Form>()
  for (const titled of [true,false]) for (const form of lone) {
    if (!!form.titles.length!==titled) continue
    const word=form.names[0] ?? ''
    if (alone.has(form.key)) { start(form); continue }
    const possible=groups.filter(group=>compatible(group,form))
    const given=possible.filter(group=>group.given===word || group.nick===word)
    const surname=possible.filter(group=>group.surname===word || group.surname.split(' ').at(-1)===word)
    const other=possible.filter(group=>group.any===word || group.middle.includes(word))
    let options: Group[]
    if (titled && !form.titles.some(t=>givenTitles.has(t))) {
      options=[...surname,...other]
      // Mr. Pell and Mrs. Pell can't both be Robin Pell.
      if (options[0]?.gender==='' && lone.some(f=>f!==form && f.names[0]===word && f.gender && form.gender && f.gender!==form.gender))
        options=options.filter(group=>group.gender)
      // Tom Carver's father is Old Man Carver.
      if (form.role || !form.titles.some(t=>/^(?:mr|mrs|miss|ms|mister)$/.test(t)))
        options=options.filter(group=>!calledByGiven(group) || form.titles.some(t=>group.titles.has(t)))
      if (!options.length) options=given
    } else if (titled) options=[...given,...other]
    else options=given.length?[...given,...other]:[...surname,...other]
    let match=choose([...new Set(options)])
    if (!match && !options.length) {
      const nick=possible.filter(group=>group.given && nicknameOf(group.given,word) ||
        !titled && group.any && !group.surname && (nicknameOf(group.any,word) && !looseNicknames.has(word) && !looseNicknames.has(group.any) || diminutive(group.any,word)))
      if (nick.length===1) match=nick[0]
    }
    if (match) link(match,form)
    else {
      if (options.length) unclear.add(form)
      start(form)
    }
  }
  for (const form of ordered) if (form.land) start(form)
  // "Old Man" on its own, once everyone called that is known.
  for (const form of ordered) if (!form.names.length) {
    const known=alone.has(form.key)?[]:groups.filter(group=>[...group.titles].some(t=>t===form.role) && compatible(group,form))
    const match=choose(known)
    if (match) link(match,form)
    else start(form)
  }

  // The writer's corrections win over everything above.
  const holds=(group: Group, key: string)=>group.forms.some(form=>form.key===key)
  const kept=new Set<Group>(), hidden=new Set<Group>()
  for (const [from,to] of edits) {
    const a=plainForm(from), b=plainForm(to), group=groups.find(g=>holds(g,a))
    if (!group) continue
    if (!b) hidden.add(group)
    else if (a===b) kept.add(group)
    else {
      const target=groups.find(g=>holds(g,b))
      if (!target) continue
      kept.add(target)
      if (target===group) continue
      target.forms.push(...group.forms)
      groups.splice(groups.indexOf(group),1)
      if (hidden.delete(group)) hidden.add(target)
    }
  }

  function isPerson(group: Group) {
    const list=group.forms
    const strong=list.reduce((n,f)=>n+f.strong,0), seen=count(group)
    let person=list.reduce((n,f)=>n+f.person,0), place=list.reduce((n,f)=>n+f.place,0)
    const cues=person, thing=list.reduce((n,f)=>n+f.thing,0)
    const titled=list.some(f=>f.titles.length && (f.names.length || f.role)), land=list.every(f=>f.land)
    const single=group.any || (group.given?'':group.forms[0]?.names[0] ?? '')
    const word=single.split('-')[0] ?? ''
    if (unclear.has(list[0] ?? {} as Form) && list.length===1 && strong<3) return false
    if (list.some(f=>f.cue && f.person>=3)) return true
    if (list[0]?.role && !list[0].names.length && list.length===1) return strong>=2 && cues>=1.5
    if (familyNames.has(single)) return strong>=1 && cues>=.6 && !titled || titled && cues>=.6
    if (parents.has(single) && !titled) return strong>=2 && cues>=1.5 && thing<strong/2
    if (land) return cues>=1.5 || strong>1
    const known=isGiven(group.given || word)
    if (known) person+=ordinaryNames.has(single)?.7:1.6
    if (titled) person+=2.5
    if (group.surname && group.given) person+=known?1.2:.3
    if (places.has(single)) place+=known?1.2:3
    if (thing>seen*.5 && !titled) return cues>=2 && cues/seen>=.35
    // Lowercase elsewhere: rose, donkey, will.
    const sure=Math.max(...list.map(certainty))
    if (sure<.5 && !titled && !group.surname) {
      if (cues<2 || cues<strong*.5 || strong<2 && cues<4) return false
    }
    if (person<=place) return false
    if (seen>=8 && cues/seen<.12) return false
    if (!strong && known && seen>1 && !ordinaryNames.has(single) && !places.has(single)) return person>=2
    return strong ? person>=1.5 : person>=(list.some(f=>f.firm)?2.5:3) && (known || list.some(f=>f.firm))
  }

  const found=groups.filter(group=>!hidden.has(group) && count(group)>0 && (kept.has(group) || isPerson(group)))
  const names=new Map<Group,string>(), used=new Set<string>()
  const byForm=new Map<string,Group>()
  for (const group of found) for (const form of group.forms) byForm.set(form.key,group)

  // Capitals in speech and in a script's directions only count for people
  // the text names elsewhere.
  for (const {part,line,tokens} of shouts) for (let i=0;i<tokens.length;i++) {
    if (!tokens[i]?.caps && !(tokens[i]?.capital && tokens[i+1]?.caps)) continue
    for (let n=Math.min(5,tokens.length-i);n;n--) {
      const run=tokens.slice(i,i+n), first=run[0], last=run.at(-1)
      if (!first || !last || !run.some(t=>t.caps) || !run.every((t,j)=>t.capital && (!j || joined(t,run[j-1] ?? t)))) continue
      const key=plainForm(run.map(t=>t.word).join(' ')), form=forms.get(key)
      if (!form || !byForm.has(key) || form.single && (common(key) || certainty(form)<.5 && !form.cue)) continue
      form.seen.push({part,line,start:first.start,end:last.end,strong:true,cued:true})
      i+=n-1
      break
    }
  }

  // Keep "Will you come?" out of Will's count.
  for (const group of found) for (const form of group.forms)
    if (certainty(form)<.8 || form.single && ordinaryNames.has(form.key) && (lower.get(form.key) ?? 0)) form.seen=form.seen.filter(s=>s.strong || s.cued)

  function label(group: Group) {
    const total=count(group), least=Math.max(1,total*.01)
    const spelling=(form: Form)=>[...form.spellings].sort((a,b)=>b[1]-a[1])[0]?.[0] ?? form.text
    const list=group.forms.filter(f=>f.seen.length)
    const rank=(form: Form)=>form.land?4:form.names.length>1?3+(form.names.length===2 && !form.titles.length?.5:0):
      form.titles.length && form.names.length?2:form.names.length?1:0
    // A full name used once in a novel isn't what the writer calls them.
    const best=list.filter(f=>f.seen.length>=least || total<100).sort((a,b)=>
      Math.floor(rank(b))-Math.floor(rank(a)) || b.seen.length-a.seen.length || rank(b)-rank(a))
    const top=best[0]
    if (!top) return group.forms[0]?.text ?? ''
    // A title only leads when it's how the text names them: Aunt Clara,
    // Old Man Carver, but Marlowe and not Detective Marlowe said once.
    if (rank(top)===2 && !top.role) {
      const bare=list.find(f=>!f.titles.length && f.names[0]===top.names[0])
      if (bare && bare.seen.length>=3*top.seen.length) return spelling(bare)
    }
    return spelling(top)
  }
  const target=new Map(edits.filter(([,to])=>to).map(([,to])=>[plainForm(to),to]))
  for (const group of found) {
    // A merge keeps the name the writer picked.
    const picked=kept.has(group)?group.forms.find(f=>target.has(f.key)):undefined
    let name=picked?target.get(picked.key) ?? '':label(group)
    if (used.has(name)) name=group.forms.map(f=>f.text).find(text=>!used.has(text)) ?? name
    used.add(name)
    names.set(group,name)
  }

  const mentions=parts.map((): Mentions=>new Map())
  for (const [group,name] of names) for (const form of group.forms) for (const {part,line,start,end} of form.seen) {
    const index=parts[part]?.[line]?.index ?? 0, list=mentions[part]?.get(index), mention={start,end,name,form:form.text}
    if (list) list.push(mention)
    else mentions[part]?.set(index,[mention])
  }
  for (const lines of mentions) for (const list of lines.values()) list.sort((a,b)=>a.start-b.start)
  return mentions
}

// Everyone in these chapters, most mentioned first.
export function castOf(mentions: readonly Mentions[]) {
  const people=new Map<string,Map<string,number>>()
  for (const lines of mentions) for (const list of lines.values()) for (const {name,form} of list) {
    const forms=people.get(name) ?? new Map<string,number>()
    forms.set(form,(forms.get(form) ?? 0)+1)
    people.set(name,forms)
  }
  return [...people].map(([name,forms]): Person=>({name,count:[...forms.values()].reduce((a,b)=>a+b,0),
    forms:[...forms].sort((a,b)=>b[1]-a[1])})).sort((a,b)=>b.count-a.count)
}

// The lines of a chapter as this module wants them. A script knows its cues,
// and leaves out places and transitions.
export function linesOf(chapter: ChapterProse): NameLine[] {
  const kinds=new Map<number,NameLine['kind']>()
  if (chapter.script) {
    const source=chapter.source.split('\n')
    let at=0
    for (const [i,{kind}] of scriptRows(source).entries()) {
      if (kind==='cue') kinds.set(at,'cue')
      else if (kind==='slug' || kind==='shift') kinds.set(at,'skip')
      at+=(source[i]?.length ?? 0)+1
    }
  }
  return [...proseLines(chapter)].map(({text,index,from})=>({text,index,kind:kinds.get(from) ??
    (!chapter.script && /^ {0,3}#{1,6}[ \t]/.test(chapter.source.slice(from,from+12))?'heading':undefined)}))
}

export const bodyLines=(body: string): NameLine[]=>[...body.matchAll(/[^\r\n]+/g)].map(({0:text,index})=>({text,index}))
