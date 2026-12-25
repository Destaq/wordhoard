// Word lists for finding the people in a manuscript. Everything is lowercase
// with straight apostrophes. A list can only tip the balance: how a name is
// used in the text decides whether it belongs to a person.
const list = (text: string) => new Set(text.trim().split(/\s+/))

export const women = list(`
  étienne
  aoife saoirse niamh caoimhe hera artemis demeter aphrodite freyja ines
  abby abigail ada adela adele adeline agatha agnes aisha alana alba alexa alexandra alexis alice alicia
  alina alison allison alma alyssa amalia amanda amara amber amelia amina amira amy ana anastasia andrea
  angela angelica angelina anika anita anja ann anna annabel anne anneke annette annie antonia anya
  april ariadne ariel arya ashley astrid athena audrey aurora ava avery ayesha barbara bea beatrice beatrix
  becca becky belinda bella berenice bernadette bertha beryl bess beth bethany betsy betty beverly bianca
  birgit blanche bonnie brenda briar bridget brigid brittany bronwyn brooke caitlin callie camila camilla
  candace cara carla carly carmen carol carolina caroline carolyn carrie cassandra cassie catalina
  catherine cathy cecilia cecily celeste celia celine charity charlene charlotte chelsea cherry cheryl chiara
  chloe christa christina christine claire clara clarissa claudia cleo clementine colette colleen connie
  constance consuelo cora coral cordelia corinne cornelia courtney cristina crystal cynthia daisy dana danielle
  daphne darlene dawn deborah debbie deirdre delia della delphine denise diana diane dina dolly dolores
  dora doris dorothea dorothy dottie edith edna eileen elaine eleanor elena eleni elif elisa elise eliza
  elizabeth ella ellen ellie elsa elsie elspeth elvira em emilia emily emma emmeline enid erica erin esme
  esmeralda esperanza estella estelle esther ethel eudora eugenia eunice eva evangeline eve evelyn faith
  fanny farah fatima faye felicia felicity fern fiona flora florence fran frances francesca frankie freda
  freya frida gabriela gabrielle gail gemma genevieve georgia georgiana geraldine gertrude gillian gina
  ginny gisela giulia gladys glenda gloria grace greta gretchen gudrun guinevere gwen gwendolyn hana harper
  hannah harriet haruka hattie hazel heather hedda heidi helen helena helga henrietta hester hilary hilda
  holly honor hope ida ilse imogen ines inga ingrid irena irene irina iris irma isabel isabella isabelle
  isla ismene isolde ivy jacqueline jada jane janet janice jasmine jean jeanette jeanne jemima jen jenna
  jennifer jenny jess jessica jessie jill jo joan joanna joanne jocelyn jodie johanna josephine josie joy
  joyce juana juanita judith judy julia juliana julie juliet june justine karen karin kat kate katerina
  katherine kathleen kathryn kathy katie katya kavita kay kayla keiko kelly kendra kerry kiera kim kirsten
  kitty kristen kristin kyoko lana lara latisha laura lauren lavinia layla leah leila lena leona leonora
  leslie leticia libby lidia lila lilian lilith lillian lily lina linda lisa liv livia liz liza lizzie
  lizzy lois lola lolly lorelei lorna lorraine lottie louisa louise lucia lucía lucille lucinda lucy
  luisa luna lydia lynn mabel mackenzie maddie madeleine madeline madison mae maeve magda magdalena maggie
  maisie mandy mara marcella marcia margaret margarita margery margot maria mariam marian marianne maribel
  marie marietta marigold marilyn marina marion marisol marissa marjorie marlene marsha marta martha
  martina mary mathilda matilda maud maude maureen mavis maxine maya meera meg megan mei melanie melinda
  melissa melody mercedes mercy meredith mia michelle mildred millicent millie mimi mina minerva minnie
  mira miranda miriam moira mollie molly mona monica morag moya muriel myra myrtle nadia nadine nan nancy
  naomi natalia natalie natasha neha nell nellie nerys nessa nettie nia nicola nicole nina nita noor nora
  norah noreen norma octavia odette olga olive olivia oona opal ophelia orla ottilie paige pam pamela
  pandora pansy patience patricia patsy patty paula pauline pearl peg peggy penelope penny persephone
  petra petunia philippa phoebe phyllis piper polly poppy portia priscilla priya priyanka prudence queenie
  rachel ramona raquel rebecca regina renata renee rhea rhiannon rhoda rita roberta robyn rosa rosalie
  rosalind rosamund rosaly rosanna rose roseanne rosemary rosie rowena roxanne ruby ruth sabina sabrina sadie saffron
  sally salma samantha sandra sandy sara sarah sasha saskia savannah scarlett selena selma serena shannon
  sharon sheila shelley shirin shirley sian sibyl sidonie sienna sigrid simone siobhan sofia sonia sonja sophia
  sophie stacey stella stephanie sue sunita susan susanna susie suzanne sybil sylvia tabitha tamara tamsin
  tanya tara tatiana teresa tess tessa thea thelma theodora theresa tilda tilly tina toni tracy trisha
  trixie trudy ulrike una ursula valentina valerie vanessa vera verity veronica vesna vicky victoria viola
  violet virginia vivian vivien wanda wendy wilhelmina willa willow wilma winifred winnie xanthe ximena
  yasmin yolanda yoko yvette yvonne zadie zahra zara zelda zoe zora zuzana
`)

export const men = list(`
  étienne
  zeus poseidon hades hermes ares dionysus odin thor loki ciarán padraig eoin oisin donal
  aaron abdul abel abner abraham abram achilles adam adrian ahmed aidan ajax alan alasdair alastair albert aldo
  alec alejandro alex alexander alexei alf alfie alfonso alfred ali alistair allan allen alonzo alvaro alvin
  ambrose amir amos anders andre andreas andrei andrew andy angel angus ansel anthony antoine anton antonio
  apollo archer archibald archie aristotle arjun arlo armand arnold arthur arturo asher ashok atticus aubrey august
  augustus austin axel aziz balthazar barnabas barnaby barney barry bart bartholomew basil bastian ben
  benedict benjamin bennett benny bernard bernardo bert bertram bertrand bill billy bjorn blaise blake bo bob
  bobby boris brad bradley bram brandon brendan brent brett brian brock bruce bruno bryan bryce buck byron
  cain caleb callum calvin cameron carl carlo carlos carlton carter casey caspar casper cecil cedric cesar chad
  charles charley charlie chase chester chris christian christopher christos chuck clarence claude claus clay clayton clement
  cliff clifford clint clive clyde cody cole colin colm conan connor conor conrad constantine cooper corey
  cormac cornelius cosmo craig curtis cuthbert cyril cyrus dale damian damien damon dan daniel danny dante
  darcy darius darren darryl dave david davy declan denis dennis denzel derek dermot desmond dev devin dewey dexter
  dick diego dieter dimitri dirk dmitri dominic don donald donovan dorian doug douglas doyle drake drew duane duncan
  dustin dwayne dwight dylan eamon earl ebenezer ed eddie edgar edmund eduardo edward edwin einar elbert eli
  elias elijah elliot elliott ellis elmer elton elvis emanuel emil emile emilio emmanuel emmett enrico
  enrique enzo eric erik ernest ernie errol erwin ethan etienne eugene evan everett ezekiel ezra fabian felipe felix
  ferdinand fergus fernando fidel finbar finn finnegan fletcher floyd forrest francis francisco franco frank franklin franz
  fred freddie freddy frederick friedrich fritz gabriel galen gareth garrett garth gary gaston gavin gene geoff
  geoffrey george gerald gerard gerhard gianni gideon gil gilbert giles giorgio giovanni glen glenn godfrey
  gordon graham grant greg gregor gregory griffin guido guillermo gunnar gunther gus gustav guy hal hamish hamlet hamza hank
  hans harlan harold harris harrison harry harvey hassan hector heinrich henri henrik henry herbert herman hiram
  hiro hiroshi homer horace horatio howard hubert hugh hugo humphrey hunter hussein ian ibrahim ichabod ignacio
  ignatius igor ike immanuel irving isaac isaiah ishmael ismail ivan ivo ivor jack jackson jacob jacques jaime
  jake jamal james jamie jan jared jarvis jason jasper javier jay jean-paul jed jeff jefferson jeffrey
  jeremiah jeremy jerome jerry jesse jethro jim jimmy joaquin joe joel joey johan johann john johnny jon jonah
  jonas jonathan jordan jorge jose josé joseph josh joshua josiah joss juan judah jude jules julian julien
  julio julius jürgen justin kai kamal karel karim karl keith ken kendrick kenji kenneth kenny kent kevin
  khalid kieran kiran kirk klaus knut konstantin kris kurt kyle lachlan lancelot lance larry lars laurence
  laurie lawrence lazarus leander lee leif leo leon leonard leonardo leopold leroy lester lev levi lewis liam
  lincoln linus lionel lloyd logan lorenzo lothar lou louis lowell luc luca lucas lucian lucius ludwig luigi luis
  lukas luke luther lyle mac magnus malachi malcolm manfred manuel marcel marcello marco marcus mario marius mark
  marlon marshall martin marty marvin mason mateo mathias matt matteo matthew matthias maurice max maxim
  maximilian maxwell mehmet melvin merlin merrill mervyn micah michael miguel mike mikhail miles milo milton mitch
  mitchell mohamed mohammed montgomery mordecai morgan morris mort mortimer moses muhammad murray mustafa myles napoleon nasir
  nate nathan nathaniel ned neil nelson neville nicholas nick nico nicolas nigel nikolai nils noah noel
  norman norris oleg oliver ollie omar orlando orson orville oscar osman oswald otis otto owen pablo paddy
  parker pascal pat patrick paul pavel pedro percival percy perry pete peter phil philip phillip pierre pieter
  porter preston quentin quincy rafael raj rajesh ralph ramon randall randolph randy raphael rashid raul ravi ray raymond
  reggie reginald remy rene reuben rex rhett rhys ricardo richard rick ricky robert roberto robin robinson rocco
  rod roderick rodney rodrigo roger roland rolf roman romeo ron ronald ronan ronnie rory roscoe ross rowan roy
  rudolf rudy rufus rupert russell ryan salvador sam sami samir samson samuel sandro sanjay santiago saul
  scott sean sebastian sergei sergio seth seymour shane shaun shawn sherlock sid sidney siegfried silas silvio simon sinbad
  sol solomon spencer stan stanislav stanley stefan stephen steve steven stewart stu stuart sven sylvester
  tadeusz tarek tariq ted teddy terence terrence terry thaddeus theo theodore thierry thomas tim timothy tobias toby
  todd tom tomas tommy tony travis trent trevor tristan troy truman tucker tyler tyrone ulrich ulysses umberto
  uriah valentin vaughn vernon victor viktor vince vincent virgil vito vlad vladimir waldo wallace wally walt
  walter ward warren wayne wendell wesley wilbur wilfred wilhelm will willard willem william willis wilson
  winston wolfgang woodrow wyatt xavier yannick yusuf yuri yves zachary zack zane zeke
`)

// Given names and nicknames that point to one person when the full name is
// known. The first word is the full name.
export const nicknames = `
  elizabeth liz lizzie lizzy eliza beth betty betsy bess libby
  margaret maggie meg peggy peg margery madge
  catherine katherine kathryn cathy kathy kate katie kat kitty
  josephine josie jo
  william will bill billy willy willie liam
  robert rob robbie bob bobby bert
  richard rick ricky dick rich richie
  thomas tom tommy
  james jim jimmy jamie jem
  john johnny jack jon
  jonathan jon jonny
  joseph joe joey
  michael mike mikey mick mickey
  edward ed eddie ned ted teddy
  theodore theo ted teddy
  charles charlie charley chuck
  henry harry hal hank
  harold harry hal
  francis frank frankie
  franklin frank
  frederick fred freddie freddy fritz
  samuel sam sammy
  samantha sam sammy
  daniel dan danny
  david dave davy
  alexander alex alec sandy sasha xander
  alexandra alex sandra sandy sasha
  nicholas nick nicky nico
  anthony tony
  antonia toni
  benjamin ben benny
  christopher chris kit
  christine christina chris chrissie tina
  matthew matt
  patrick pat paddy
  patricia pat patsy patty trish tricia
  peter pete
  philip phillip phil pip
  ronald ron ronnie
  donald don donnie
  stephen steven steve stevie
  andrew andy drew
  gregory greg
  jeffrey geoffrey jeff geoff
  lawrence laurence larry laurie
  leonard leo len lenny
  albert al bert bertie
  alfred alf alfie fred
  arthur art artie
  raymond ray
  timothy tim timmy
  walter walt wally
  zachary zach zack
  joshua josh
  jacob jake
  isaac ike
  ezekiel zeke
  nathaniel nathan nate nat
  tobias toby
  eleanor ellie nell nellie nora ella
  helen nell nellie
  ellen nell nellie ellie
  penelope penny
  susan susanna sue susie suzy
  sarah sally sadie
  rebecca becky becca
  deborah debbie deb
  dorothy dot dottie dolly dora
  florence flo florrie flossie
  frances fran frannie fanny frankie
  gwendolyn gwen
  jennifer jen jenny
  jessica jess jessie
  judith judy
  martha marty mattie
  matilda tilda tilly mattie
  mary molly polly mae mamie
  abigail abby gail
  victoria vicky tori vic
  victor vic
  virginia ginny
  theresa teresa tess tessa terry
  veronica ronnie vera
  winifred winnie freddie
  amelia amy millie
  emily em emmy millie
  isabella isabel isabelle bella izzy belle
  natalia natasha tasha
  stanley stan
  terence terry
  vincent vince vinnie
  leopold leo poldy
  gabriel gabe
  gilbert gil bert
  herbert bert herb
  augustus gus august
  angela angie
  barbara barb babs
  beatrice bea trixie
  sidney sid siddy
`.trim().split('\n').map(line => line.trim().split(/\s+/))

// Two different people often carry these pairs, so a shared nickname needs a
// surname before it counts.
export const looseNicknames = list('jack jamie jon kit liam nora ella sally polly molly mae dora will harry hal sasha theo ellie nell nellie jo mattie leo fred bert em amy')

export const maleTitles = list(`
  mr mister sir lord king prince duke baron count uncle grandpa granddad grandfather father brother
  monsieur herr señor senor signor signore emperor squire friar rabbi sheikh sultan viscount marquis papa pope
`)
export const femaleTitles = list(`
  mrs ms miss lady queen princess duchess baroness countess aunt auntie aunty grandma granny nana
  grandmother mother sister madame mme mademoiselle mlle frau fraulein fräulein señora señorita senora
  senorita signora signorina dame empress widow mama viscountess
`)
export const otherTitles = list(`
  mx dr doctor prof professor captain capt lieutenant lt sergeant sgt corporal cpl private general gen
  colonel col major commander admiral officer detective inspector constable sheriff deputy marshal agent
  chief judge justice president senator governor mayor minister reverend rev pastor bishop cardinal saint
  st coach chef cousin comrade ambassador chancellor secretary superintendent warden councillor nurse
  master archbishop deacon
`)
// Titles used with a given name. The others usually take a surname.
export const givenTitles = list(`
  sir king prince uncle grandpa granddad grandfather father brother queen princess aunt auntie aunty
  grandma granny nana grandmother mother sister saint st cousin pope dame papa mama friar emperor empress
`)
// A parent or grandparent can go by the word alone.
export const familyNames = list(`
  mom mum mommy mummy mama mamma dad daddy papa pop pops grandma grandpa granny gran nana gramps grandad granddad
`)
export const parents = list('mother father grandmother grandfather')

export const epithets = list(`
  old young little big fat tall crazy mad blind long black red white lame tiny wee ol' ole lucky one-eyed slim
`)
export const roles = new Map(`
  man:m lady:f woman:f boy:m girl:f fella:m timer: lad:m witch:f widow:f gentleman:m
`.trim().split(/\s+/).map(pair => pair.split(':') as [string, string]))
// These say how the speaker feels, not who it is.
export const endearments = list('dear dearest poor sweet good darling beloved late blessed')

export const particles = list(`
  de del della dello der den di da dal das dos du la le van von zu zur ten ter bin ibn bint al el af av
`)
export const suffixes = list('jr sr ii iii iv vi vii viii ix xi xii xiii xiv')

// Never people: the calendar, peoples, languages, faiths, brands, institutions
// and things that English capitalizes.
export const notPeople = list(`
  january february march july september october november december jan feb mar apr jun jul aug sep sept oct nov dec
  monday tuesday wednesday thursday friday saturday sunday mondays tuesdays wednesdays thursdays fridays
  saturdays sundays mon tue tues wed thu thur thurs fri
  christmas xmas easter halloween thanksgiving lent advent ramadan hanukkah passover diwali michaelmas eve
  whitsun yule epiphany midsummer valentine's
  english french german spanish italian portuguese dutch flemish danish swedish norwegian finnish icelandic
  polish czech slovak hungarian romanian bulgarian serbian croatian bosnian albanian greek turkish russian
  ukrainian belarusian lithuanian latvian estonian georgian armenian persian iranian iraqi arab arabic
  hebrew yiddish israeli palestinian egyptian moroccan algerian tunisian african asian european indian
  pakistani bengali hindi urdu tamil punjabi nepali tibetan chinese mandarin cantonese japanese korean
  vietnamese thai malay indonesian filipino tagalog australian canadian american mexican brazilian
  argentine argentinian chilean peruvian colombian cuban jamaican haitian irish scottish scots welsh cornish
  british gaelic latin norse viking roman saxon norman celtic gothic victorian edwardian georgian elizabethan
  swiss austrian belgian swahili zulu yoruba igbo hausa esperanto cherokee navajo sioux apache lakota
  germans italians russians americans canadians australians indians mexicans arabs jews greeks turks poles
  romans saxons vikings swedes danes finns norwegians spaniards frenchman frenchmen englishman englishmen
  irishman irishmen scotsman dutchman welshman frenchwoman englishwoman
  christian christians catholic catholics protestant protestants lutheran lutherans methodist methodists
  baptist baptists quaker quakers anglican presbyterian mormon mormons muslim muslims islam islamic jew
  jewish judaism hindu hindus hinduism buddhist buddhists buddhism sikh orthodox christianity puritan
  puritans atheist
  god gods lord jesus christ almighty heaven hell satan devil allah bible koran quran torah gospel scripture
  creator goddess holy ghost
  google facebook instagram twitter tiktok youtube netflix spotify amazon apple microsoft samsung sony nokia
  iphone ipad android windows zoom slack whatsapp uber lyft airbnb skype snapchat reddit wikipedia linkedin
  toyota honda ford chevrolet chevy buick cadillac chrysler dodge jeep volvo volkswagen bmw mercedes-benz audi
  porsche ferrari fiat renault peugeot nissan mazda subaru hyundai kia tesla vespa harley-davidson cessna boeing
  coke coca-cola pepsi sprite starbucks mcdonald's subway ikea walmart target tesco costco nike adidas levi's
  kleenex band-aid velcro tupperware polaroid xerox lego barbie disney nintendo playstation xbox kodak
  rolex guinness heineken budweiser jameson marlboro nutella oreo cheerios spam tylenol aspirin prozac valium
  internet web wi-fi wifi tv ok okay dna bbc cnn nasa fbi cia nypd gps atm ceo phd
  congress parliament senate army navy air marines police government union state states republic federation
  republican republicans democrat democrats tory tories labour whig whigs communist communists nazi nazis
  fascist socialist soviet soviets treasury
  earth moon sun mars venus jupiter saturn neptune uranus pluto mercury orion milky polaris
  north south east west northern southern eastern western midwest
  spring summer autumn fall winter noon midnight
  i a an i'm i've i'll i'd he's he'd he'll she'd she'll she's it's we're we've we'll we'd you're you've you'll you'd
  they're they've they'll they'd that's there's here's what's who's where's how's when's let's don't doesn't didn't
  can't couldn't won't wouldn't shouldn't isn't aren't wasn't weren't hasn't haven't hadn't ain't mustn't
  yes yeah yep nope okay ok please thanks thank hello hi hey oh ah aha aye ay well sorry sure fine damn goddamn wow
  ouch oops hush shh ugh hmm hm um uh er eh huh ha haha bah humbug alas amen bravo hurrah hooray cheers goodbye
  goodnight bye tut-tut whoa yikes gosh gee heavens
  ma'am madam gentleman gentlemen ladies sirs
  renaissance reformation enlightenment depression prohibition holocaust blitz titanic
  chapter scene book part volume prologue epilogue appendix act interlude
  covid covid-19 aids flu
`)

// Words that open a sentence far more often than they name anyone.
export const openers = list(`
  when while then than if as because since until unless although though whether whenever wherever whatever
  perhaps maybe even still yet again also only every each either neither both another other others some any
  all most many much few several enough no none nothing nobody everybody everyone everything somebody someone
  something anybody anyone anything somewhere nowhere everywhere such same own once twice never always often
  sometimes usually rarely seldom soon later earlier today tonight tomorrow yesterday now here there where why how
  behind beside besides beneath below above under over across along around through throughout toward towards
  against among between beyond inside outside near off onto into upon within without before after during
  despite except like unlike instead rather quite almost nearly just already finally suddenly slowly quickly
  quietly gently carefully meanwhile afterwards eventually however therefore thus hence indeed anyway certainly
  clearly apparently obviously probably possibly surely truly honestly exactly outright
  first second third last next one two three four five six seven eight nine ten eleven twelve twenty hundred
  half dozen both which who whom whose what this that these those the and but or nor so for
  he she it they we you my your his her its our their mine yours hers ours theirs me him us them
  is are was were be been being am do does did done have has had will would shall should can could may might must
  good bad great new old right wrong left true false big small long short little nice better best worse worst
  come go get stop wait look listen hold give take make let tell say see keep leave put run sit stand try turn
  think know want need ask call help bring find feel seem open close shut move stay stand watch
  of in on at to from by with about up down out back away too very not
`)

// Common words that are also given names. A capital at the start of a sentence
// says nothing about them.
export const ordinaryNames = list(`
  will mark rose grace hope faith joy dawn bill jack frank art may june april august summer autumn ray gene pat
  sue rob grant chase hunter miles dick penny ruby pearl iris ivy lily daisy violet olive holly heather robin
  jay drew max victor sandy ginger amber crystal jade melody harmony carol chip buck buddy rusty dusty earl
  dean guy angel christian patience charity mercy honor verity prudence constance fern hazel willow poppy
  basil clay cliff glen kay kitty dolly mason carter porter fletcher archer ward don don mac opal cherry
  briar coral myrtle pansy petunia marigold saffron luna aurora brook brooke queenie sol target miles
`)

export const places = list(`
  africa asia europe america antarctica australia oceania atlantic pacific arctic baltic mediterranean
  caribbean adriatic aegean danube rhine thames seine nile amazon mississippi missouri hudson volga ganges
  tiber elbe loire rhone alps andes himalayas rockies pyrenees everest sahara siberia
  england scotland wales ireland britain ulster france germany prussia spain portugal italy sicily sardinia
  switzerland austria hungary bohemia moravia slovakia slovenia croatia serbia bosnia albania macedonia greece
  crete cyprus turkey bulgaria romania moldova ukraine russia belarus poland lithuania latvia estonia finland
  sweden norway denmark iceland greenland netherlands holland belgium flanders luxembourg malta monaco
  egypt libya tunisia algeria morocco sudan ethiopia somalia kenya uganda tanzania rwanda congo angola zambia
  zimbabwe mozambique namibia botswana nigeria ghana senegal mali liberia cameroon madagascar
  israel palestine lebanon syria iraq iran persia kuwait qatar yemen oman arabia afghanistan pakistan india
  bangladesh nepal bhutan tibet china mongolia korea japan taiwan vietnam laos cambodia thailand burma myanmar
  malaysia singapore indonesia java sumatra bali borneo philippines fiji samoa tahiti
  canada mexico guatemala honduras nicaragua panama cuba jamaica haiti bermuda bahamas barbados trinidad
  colombia venezuela ecuador peru bolivia brazil paraguay uruguay argentina chile patagonia
  london paris berlin rome madrid lisbon vienna prague brno budapest warsaw krakow moscow petersburg leningrad
  stockholm oslo copenhagen helsinki reykjavik amsterdam rotterdam brussels antwerp bruges geneva zurich
  bern munich hamburg frankfurt cologne dresden leipzig milan venice florence naples turin genoa bologna pisa siena
  verona palermo athens istanbul constantinople ankara cairo alexandria tangier marrakesh casablanca tunis
  jerusalem bethlehem nazareth damascus beirut baghdad tehran kabul delhi mumbai bombay calcutta kolkata
  madras chennai bangalore lahore karachi dhaka beijing peking shanghai hong kong macau tokyo kyoto osaka
  hiroshima nagasaki seoul bangkok hanoi saigon manila jakarta sydney melbourne brisbane perth adelaide
  auckland wellington toronto montreal ottawa vancouver quebec halifax winnipeg calgary
  dublin belfast cork galway limerick edinburgh glasgow aberdeen dundee inverness cardiff swansea manchester
  liverpool birmingham leeds sheffield bristol oxford cambridge york bath brighton dover canterbury norwich
  nottingham plymouth southampton portsmouth cornwall devon dorset somerset sussex kent essex surrey yorkshire
  lancashire cumbria norfolk suffolk northumberland derbyshire hertfordshire wessex soho westminster
  barcelona seville granada valencia bilbao toledo marseille lyon bordeaux nice toulouse normandy brittany
  provence burgundy bavaria saxony tuscany lombardy piedmont calabria catalonia andalusia galicia
  alabama alaska arizona arkansas california carolina colorado connecticut delaware florida georgia hawaii
  idaho illinois indiana iowa kansas kentucky louisiana maine maryland massachusetts michigan minnesota
  montana nebraska nevada ohio oklahoma oregon pennsylvania tennessee texas utah vermont virginia washington
  wisconsin wyoming dakota
  manhattan brooklyn queens bronx harlem boston philadelphia baltimore pittsburgh cleveland detroit chicago
  milwaukee minneapolis cincinnati louisville nashville memphis atlanta savannah charleston miami tampa orlando
  houston dallas austin denver phoenix tucson albuquerque vegas reno seattle portland sacramento oakland hollywood
  anchorage honolulu havana kingston lima bogotá bogota caracas quito santiago
  olympus atlantis avalon eden babylon troy sparta carthage narnia netherfield odessa trincomalee
`)

// "Hill" after a given name is a surname, after anything else it is a hill.
export const placeEndings = list(`
  street road lane avenue boulevard drive court square place alley way highway route terrace crescent row gate
  hill hills mountain mountains mount ridge valley canyon cliff cliffs rock rocks peak pass
  river creek brook lake pond bay harbor harbour sea ocean island islands isle beach coast cove falls strait
  spring springs well wells
  park garden gardens forest wood woods heath moor marsh field fields meadow farm ranch orchard mill
  bridge station airport port pier dock docks tunnel tower towers castle palace manor hall house lodge inn
  hotel motel tavern pub bar cafe café diner restaurant theater theatre cinema museum gallery library
  church chapel cathedral abbey temple mosque synagogue monastery priory churchyard cemetery
  school college university academy institute hospital clinic asylum prison jail
  bank company corporation inc ltd llc co corp trading brothers sons associates group society association
  club league party committee council commission department ministry bureau agency office embassy court
  city town township village county shire province kingdom empire district borough parish heights territory
  army navy guard regiment brigade battalion corps fleet police
  war wars battle siege revolution treaty act law code bill amendment
  day night week month year age era eve festival fair games cup
  times post tribune gazette herald chronicle journal magazine review press news
  center centre plaza mall market store stores shop building apartments estate estates
`)
export const placeStarts = list(`
  mount mt lake fort port cape point san santa são los las new north south east west upper lower great royal
  northern southern eastern western central grand united el
`)
// Surnames in their own right after a given name.
export const surnameEndings = list(`
  hill mountain cliff cliffs brook lake bay beach wells well park garden forest wood woods heath moor marsh field fields
  farm mill bridge tower hall house church abbey temple law day knight week fair post press bush rivers banks
  castle lane street rowe gate gates court way post marsh pond brooks springs spring peak west north law bill club
  marshall sons
`)

// After "the", these make the name an address or a family, not a person.
export const households = list(`
  family household house home farm place ranch estate residence property land barn store shop mill office
  boys girls brothers sisters children kids twins clan crew gang case file affair murder murders name line fortune
  boy girl kid kids wedding funeral job account trial tomb grave yard garden field fields road bridge dog dogs
  car truck boat van mansion apartment building building's collection method effect
`)

// Only people do these (and the animals and machines that talk in stories).
export const personVerbs = list(`
  said says asked asks replied replies answered answers whispered whispers shouted shouts muttered mutters
  murmured murmurs nodded nods smiled smiles laughed laughs shrugged shrugs sighed sighs frowned frowns
  grinned grins waved waves yelled yells told tells thought thinks wondered wonders knew knows remembered
  remembers believed believes blinked blinks winked gasped groaned snorted chuckled giggled swallowed
  shivered knelt glanced stared stares watched watches listened listens grabbed hugged kissed coughed
  sneezed yawned wept cried cries begged pleaded promised agreed disagreed admitted insisted suggested
  explained added interrupted continued hesitated scowled winced blushed glared grimaced sniffed spat
  wanted wants hated hates loved loves liked likes tried tries decided decides refused refuses
  poured drank ate wrote read dressed sat sits stood stands walked walks ran leaned reached
  called calls demanded inquired enquired exclaimed snapped hissed growled barked breathed joked lied
  thanked apologized apologised argued complained confessed guessed hoped wished noticed heard felt saw
  looked looks turned lifted picked put took wiped rubbed folded shook tapped pointed paused
  cursed prayed sang whistled hummed drove married
`)
// "She told Mara": the person on the receiving end.
export const towardPeople = list(`
  like likes liked said told asked thanked called kissed hugged married loved hated met greeted followed helped knew
  watched warned begged promised trusted missed blamed forgave invited reminded woke fed dressed
  asks tells thanks calls loves meets sees saw see heard visited introduced named with answered
  replied whispered shouted muttered murmured cried added sighed yelled snapped hissed laughed nodded and
  asking telling calling watching meeting marrying seeing thanking meet marry beside behind
`)
export const bodyAndKin = list(`
  hand hands eyes eye face voice hair head shoulder shoulders arm arms mouth lips cheek cheeks finger fingers
  chest heart back knees knee leg legs foot feet neck throat chin nose ears ear brow smile laugh gaze breath
  mother father brother sister wife husband son daughter uncle aunt cousin nephew niece friend friends
  parents grandmother grandfather boyfriend girlfriend mind thoughts name face boots coat hat sleeve pocket
`)
export const insidePlaces = list('in into inside across throughout via near outside reached left entered visited')
export const towardPlaces = list('to from toward towards of at for beyond past')
// Names on a cue that belong to nobody in particular.
export const notSpeakers = list(`
  all both everyone everybody crowd together voice voices narrator chorus continued montage intercut super
  title titles later end others omnes
`)
