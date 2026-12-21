// English word forms for Craft. The tokenizer lowercases words and folds
// curly apostrophes to straight ones before matching these sets.
const list = (text: string) => new Set(text.trim().split(/\s+/))

// Common nouns, adjectives and verbs caught by an -ly suffix search.
export const notAdverbs = list(`
  ally apply belly bully butterfly chilly comply curly daily deadly early elderly
  family fly friendly ghastly heavenly holy homely imply jelly jolly likely
  lively lonely lovely lowly melancholy monthly only orderly reply rely silly
  sly smelly supply ugly unlikely weekly worldly yearly
  billy emily holly kelly lily molly polly sally
`)

export const filters = list(`
  see sees saw seen seeing look looks looked looking watch watches watched watching
  hear hears heard hearing listen listens listened listening
  feel feels felt feeling sense senses sensed sensing notice notices noticed noticing
  smell smells smelled smelt smelling taste tastes tasted tasting
  perceive perceives perceived perceiving observe observes observed observing
  realize realizes realized realizing realise realises realised realising
  wonder wonders wondered wondering seem seems seemed seeming
  decide decides decided deciding know knows knew known knowing
  think thinks thought thinking believe believes believed believing
  remember remembers remembered remembering imagine imagines imagined imagining
  understand understands understood understanding recognize recognizes recognized
  recognizing recognise recognises recognised recognising
`)

export const hedges = list(`
  just really very quite somehow suddenly actually rather almost slightly
  apparently basically certainly clearly completely definitely especially even
  extremely fairly finally hardly indeed literally maybe nearly obviously
  particularly perhaps possibly practically probably simply somewhat sort
  surely totally truly usually virtually
`)

export const plainTags = list('say says said saying ask asks asked asking')
export const otherTags = list(`
  add adds added adding admit admits admitted admitting
  answer answers answered answering argue argues argued arguing
  bark barks barked barking beg begs begged begging
  bellow bellows bellowed bellowing blurt blurts blurted blurting
  call calls called calling cry cries cried crying
  demand demands demanded demanding exclaim exclaims exclaimed exclaiming
  explain explains explained explaining gasp gasps gasped gasping
  growl growls growled growling hiss hisses hissed hissing
  insist insists insisted insisting interrupt interrupts interrupted interrupting
  joke jokes joked joking moan moans moaned moaning
  mumble mumbles mumbled mumbling murmur murmurs murmured murmuring
  mutter mutters muttered muttering plead pleads pleaded pled pleading
  protest protests protested protesting remark remarks remarked remarking
  reply replies replied replying respond responds responded responding
  retort retorts retorted retorting scream screams screamed screaming
  shout shouts shouted shouting sigh sighs sighed sighing
  snap snaps snapped snapping snarl snarls snarled snarling
  sob sobs sobbed sobbing stammer stammers stammered stammering
  suggest suggests suggested suggesting tell tells told telling
  warn warns warned warning whisper whispers whispered whispering
  yell yells yelled yelling
`)

export const beForms = list(`
  am is are was were be been being isn't aren't wasn't weren't
  i'm you're he's she's it's we're they're that's there's
`)

// Past participles with no regular -ed ending.
export const participles = list(`
  beaten become begun bent bitten blown born borne bought bound broken brought
  built burnt cast caught chosen come cost cut dealt done drawn drunk driven eaten
  fallen fed felt fought found forgotten forgiven frozen given gone got gotten
  grown had heard held hidden hit hurt kept known laid led left lent let lit
  lost made meant met paid put read ridden risen run rung said seen sent set shaken
  shot shown shut slain sold spent split spoken spread stolen struck sung sunk
  swept taken taught thought thrown told torn understood woken worn won written
`)

// Additional exclusions beyond Flow's stopwords, including common words
// capitalized at the start of quoted speech or in chapter headings.
export const notNames = list(`
  january february march april may june july august september october november december
  jan feb mar apr jun jul aug sep sept oct nov dec
  monday tuesday wednesday thursday friday saturday sunday
  mon tue tues wed thu thur thurs fri sat sun
  mr mrs ms mx miss dr doctor professor prof sir madam ma'am lord lady king queen
  prince princess duke duchess saint st rev reverend captain capt lieutenant
  general colonel sergeant president master father mother uncle aunt jr sr
  chapter scene book part volume prologue epilogue
  one two three four five six seven eight nine ten first second third last
  i'm i've i'll i'd he's he'd he'll she'd she'll we're we've we'll we'd
  they're they've they'll they'd that's there's what's who's let's
  yes yeah nope okay ok please thanks thank hello hi hey oh ah well good
  right come go get stop wait look listen sorry sure fine god damn
`)

// Common finite verbs. Regular past forms are handled by suffix in the scan.
export const pastVerbs = list(`
  was were wasn't weren't had hadn't did didn't went came became began
  blew broke brought bought built caught chose cut dealt drew drank drove ate fell
  fed felt fought found forgot froze gave got grew heard held hid hit hurt kept
  knew laid lay led left let lost made meant met paid put ran rang rode rose
  said saw sent set shook shot shut sold slept spoke spent stood stole
  sat sang took taught thought threw told understood woke wore won wrote
`)
export const presentVerbs = list(`
  am is are isn't aren't have has haven't hasn't do does don't doesn't
  i'm you're he's she's it's we're they're i've you've we've they've
  go goes come comes become becomes begin begins bring brings buy buys
  believe believes decide decides drink drinks eat eats feel feels find finds
  give gives get gets grow grows hear hears hold holds keep keeps know knows
  leave leaves live lives look looks lose loses love loves make makes mean means
  meet meets move moves need needs notice notices remember remembers
  run runs say says ask asks see sees seem seems sit sits sleep sleeps
  speak speaks stand stands start starts stop stops take takes tell tells
  think thinks try tries turn turns understand understands wait waits walk walks
  want wants watch watches wear wears wonder wonders write writes
`)

// Explicit time references are separate from grammatical tense.
export const pastMarkers = list(`
  yesterday ago earlier previously once formerly lately recently past before
  then last childhood
`)
export const presentMarkers = list(`
  now today tonight presently currently nowadays still present immediately
`)
export const futureMarkers = list(`
  tomorrow soon later next future someday eventually afterwards afterward
  will won't shall i'll you'll he'll she'll it'll we'll they'll that'll
`)
