// Made-up passages with the people a reader would list. The first name is the
// one to show, the others are forms that belong to the same person.
export interface Passage { name: string, text: string, cast: string[][], script?: boolean }

export const passages: Passage[] = [
  {name:'an epithet of three words', cast:[['Old Man Carver','Carver','Old Man'],['Josie']],
    text:`Old Man Carver kept his gate chained. Josie had never seen Old Man Carver smile. “Evening,” said Carver, and he spat.
Josie looked at the Old Man’s boots. “Evening, Mr. Carver.”
Old Man grunted. Then Carver let her through, and Josie ran.`},
  {name:'farm animals by name', cast:[['Donkey'],['Ox'],['Kid']],
    text:`Donkey stood in the rain. “Is it over?” asked Ox.
“Not yet,” Donkey said. The rain ran off his ears. Behind them Kid was crying, and Ox leaned against Donkey until the shaking stopped.
“Hush, Kid,” said Donkey.`},
  {name:'two sisters and their father', cast:[['Ellen Marsh','Ellen'],['Ruth Marsh','Ruth'],['Mr. Marsh']],
    text:`Ellen Marsh was the elder by a year. Ruth Marsh was the taller. When Mr. Marsh came home he hung up his hat and asked Ellen for the paper.
“Ruth has it,” said Ellen. Ruth held it behind her back, and Mr. Marsh sighed.`},
  {name:'husband and wife', cast:[['Mr. Pell'],['Mrs. Pell']],
    text:`The shop belonged to Mr. and Mrs. Pell. Mr. Pell cut the cloth. Mrs. Pell counted the money twice and never told Mr. Pell when it was short.`},
  {name:'a doctor by surname', cast:[['Dr. Amara Osei','Osei','Dr. Osei','Amara'],['Lionel']],
    text:`Dr. Amara Osei washed her hands. The nurse had already gone. “How long, Dr. Osei?” Lionel asked.
Osei didn’t answer him. She dried each finger, and Lionel watched. “Amara,” he said at last, “please.”`},
  {name:'particles in surnames', cast:[['Pieter van der Berg','Pieter','Van der Berg'],['Lucía de la Cruz','Lucía']],
    text:`Pieter van der Berg had sold the boat. He told Lucía de la Cruz over soup, and Lucía put down her spoon.
“To whom?” she asked. Pieter shrugged. Nobody had ever seen Van der Berg blush before.`},
  {name:'Irish names and possessives', cast:[["Nora O'Shea",'Nora',"O'Shea"],['Finnegan']],
    text:`They found Nora O’Shea’s bicycle in the ditch. “That’s O’Shea’s, all right,” said Finnegan.
He lifted it by the wheel. Nora’s scarf was still tied to the handlebars, and Finnegan untied it.`},
  {name:'double given names', cast:[['Mary-Louise','Mary-Louise Tanner'],['Jean-Paul']],
    text:`Jean-Paul carried the cake. Behind him Mary-Louise carried nothing and complained about her arms. “You could help,” said Jean-Paul.
“I could,” said Mary-Louise. She smiled at Jean-Paul’s back.`},
  {name:'initials', cast:[['J. R. Whitlock','Whitlock'],['Dana']],
    text:`The letters were signed J. R. Whitlock. Dana had found eleven of them. “Who was Whitlock?” she asked the clerk.
He looked at the page. “J. R. Whitlock built this library,” he said. Dana folded the letter.`},
  {name:'a nickname in quotes', cast:[['Robert Kincaid','Robert “Bobby” Kincaid','Bobby','Kincaid'],['Tess']],
    text:`Robert “Bobby” Kincaid fixed radios. Tess brought him one that hummed. “Leave it,” Bobby said.
Tess left it. A week later Bobby handed it back, and it still hummed, and Kincaid charged her two dollars.`},
  {name:'a nickname from the full name', cast:[['Elizabeth Hargrave','Elizabeth','Lizzie'],['Walter']],
    text:`Elizabeth Hargrave hated the cold. Walter lit the stove without being asked. “Lizzie,” he said, “come here.”
Lizzie came. Later Elizabeth would say that the stove had decided it, and Walter let her say so.`},
  {name:'names only at the start of a sentence', cast:[['Mira'],['Theo']],
    text:`Mira laughed. Theo shook his head. Mira laughed again, louder. Theo smiled in spite of himself. Nobody else came. Rain fell all night.`},
  {name:'ordinary words that open sentences', cast:[['Hester']],
    text:`Behind Hester the door closed. When Hester turned, nothing moved. Dust hung in the light. Thunder rolled somewhere. But Hester waited. Perhaps she had imagined it. Even so, she didn’t sit. Lightning struck. Dust again.`},
  {name:'places', cast:[['Ivo']],
    text:`Ivo left Prague in the morning. By noon he was in Brno, and by dark he had crossed into Austria. He had wanted to see Vienna since he was a boy. The Danube was brown. In Vienna Ivo bought a map of Italy.`},
  {name:'invented places', cast:[['Sorrel'],['Tamsin']],
    text:`The road to Varn climbed for two days. Nobody in Varn slept well. “They say the wells are bad in Varn,” said Tamsin.
Sorrel laughed. “They say that of Karsholt too.” They came into Karsholt at dusk, and Tamsin asked Sorrel for the last of the bread.`},
  {name:'streets and buildings', cast:[['Gus']],
    text:`Gus lived on Maple Street, above the Rusty Anchor. On Sundays he walked past Saint Mary’s Church to Harker Bridge. The Royal Hotel had closed. Gus waved at the Royal Hotel anyway.`},
  {name:'months and days', cast:[['June'],['Colm']],
    text:`In June they painted the boat. “Hand me the brush,” June said. Colm handed June the brush. It was a Tuesday in June, or it might have been July. By August Colm had left, and June painted alone.`},
  {name:'languages and nationalities', cast:[['Anneke']],
    text:`Anneke spoke Dutch at home and English at work. The Germans next door spoke neither. A Frenchman had once taught Anneke a Spanish song. She sang it on Christmas Eve, in bad Spanish, to a room of Lutherans.`},
  {name:'brands', cast:[['Marcus'],['Priya']],
    text:`Marcus parked the Toyota behind the Starbucks. He searched Google for her name and found nothing. “Try Instagram,” said Priya. Marcus put the iPhone face down. Priya drank his Coke.`},
  {name:'interjections', cast:[['Bea']],
    text:`“Oh God,” said Bea. “Jesus, look at it.” She backed away. “Okay. Okay, Bea. Think.” Well, thinking had never helped. “Christ,” Bea said, and she picked up the shovel. “Yes, Sir,” she told the snake. “No, Sir.”`},
  {name:'a script', script:true, cast:[['Old Man Carver','Carver'],['Josie'],['Waiter']],
    text:`INT. DINER - NIGHT

OLD MAN CARVER sits alone. JOSIE (30s) slides into the booth.

JOSIE
You came.

CARVER (CONT'D)
(not looking up)
I was hungry.

WAITER
What'll it be?

JOSIE
Coffee. He'll have pie, won't you, Carver?

CUT TO:

EXT. PARKING LOT - LATER

Carver counts his change. Josie waits by the truck.`},
  {name:'a script with notes on the cue', script:true, cast:[['Mara Voss','Mara'],['Dr. Lind']],
    text:`EXT. HARBOR - DAWN

MARA VOSS drags a net across the dock.

DR. LIND (O.S.)
That net is evidence.

MARA
It's a net.

DR. LIND
Mara.

FADE OUT.`},
  {name:'shouting', cast:[['Carver'],['Josie']],
    text:`“CARVER!” Josie yelled. Carver didn’t turn. “CARVER, THE BARN!” Then he smelled it. He ran, and Josie ran after Carver with the bucket.`},
  {name:'a vocative', cast:[['Wren'],['Silas']],
    text:`“Listen, Wren.” Silas lowered his voice. “If they ask, you were with me.”
“I was with you, Silas.”
“Good.” He touched her sleeve. “Good, Wren.”`},
  {name:'family words as names', cast:[['Mom'],['Grandpa'],['Eli']],
    text:`Mom was already at the stove. “Ask Grandpa,” she said. Eli asked Grandpa. Grandpa said to ask Mom. My mother has a sister, but my grandpa had nobody. Eli went back and told Mom that Grandpa was asleep.`},
  {name:'an aunt with a given name', cast:[['Aunt Clara','Clara'],['Uncle Dev','Dev']],
    text:`Aunt Clara had a parrot. Uncle Dev had opinions about it. “It bites,” said Uncle Dev. “It bites you,” said Aunt Clara.
Dev reached for his tea. Clara smiled at the bird.`},
  {name:'a surname shared by a couple', cast:[['Tom Abbot','Tom'],['Lena Abbot','Lena'],['Inspector Rourke','Rourke']],
    text:`Inspector Rourke sat between them. Tom Abbot stared at his hands. Lena Abbot stared at Tom. “Which of you locked the shed?” asked Rourke.
“I did,” said Lena. “She didn’t,” said Tom. Rourke wrote both down.`},
  {name:'the man called by his surname', cast:[['Sergeant Boyle','Boyle'],['Katie Boyle','Katie'],['Finch']],
    text:`Sergeant Boyle had one daughter. Katie Boyle was nine and knew every constable by name. “Where’s my father?” Katie asked Finch. Finch pointed. Boyle was asleep at his desk. Katie put a biscuit in Boyle’s pocket, and Finch said nothing.`},
  {name:'a name that is also a verb', cast:[['Will'],['Grace']],
    text:`“Will you come?” asked Grace. “I will,” said Will. She had never known Will to say no. Grace took his arm. Will the rain hold? Nobody could say. She thanked Will at the gate, with as much grace as she had left, and Will blushed.`},
  {name:'a flower and a color', cast:[['Rose'],['Violet']],
    text:`Rose cut the stems. A rose is a rose until it dies. “Too short,” said Violet. Rose glared at Violet. The sun rose behind the greenhouse. The violet ones never sold. Violet knew it, and Rose knew that Violet knew.`},
  {name:'animals that are only animals', cast:[['Bramble'],['Otis']],
    text:`The fox came back at night. Otis heard it by the hens. His dog, Bramble, heard it too. The Fox River ran behind the house. “Go on, Bramble,” said Otis. Bramble looked at Otis, looked at the dark, and lay down.`},
  {name:'the Fox as a character', cast:[['Fox'],['Heron']],
    text:`Fox set the table with flat plates. “Do begin,” said Fox. Heron looked at the soup. “You are too kind,” Heron said, and he tapped the plate with his beak. The next week Heron invited Fox to supper.`},
  {name:'a book title and a ship', cast:[['Imogen'],['Captain Drury','Drury']],
    text:`Imogen had read The Night Garden twice. She was on the last page when Captain Drury knocked. The Meridian had sprung a leak. “How bad?” asked Imogen. Drury closed the book for her. “The Meridian has seen worse,” he said.`},
  {name:'Arabic and Persian names', cast:[['Omar al-Rashid','Omar','al-Rashid'],['Shirin']],
    text:`Omar al-Rashid sold clocks. Shirin wound them. “You’re late,” said Shirin, though every clock disagreed. Omar bowed. In that shop, al-Rashid was never late, and Shirin never forgave him for it.`},
  {name:'Russian names with patronymics', cast:[['Anna Petrovna','Anna'],['Nikolai Ivanovich Sokolov','Nikolai','Nikolai Ivanovich','Sokolov']],
    text:`Anna Petrovna poured the tea. Nikolai Ivanovich Sokolov asked for jam. “There’s no jam, Nikolai Ivanovich,” said Anna Petrovna.
Sokolov looked at the ceiling. Anna sat down. “There was jam,” said Nikolai.`},
  {name:'East Asian names', cast:[['Li Wei'],['Haruka Tanaka','Haruka','Tanaka']],
    text:`Li Wei folded the crane in eleven moves. Haruka Tanaka needed thirty. “Again,” said Li Wei. Haruka unfolded hers. Li Wei smiled at Tanaka’s frown, and Haruka threw the paper at Li Wei.`},
  {name:'invented names', cast:[['Zorath'],['Quillin'],['Eshka']],
    text:`Zorath drew the knife. “Not here,” whispered Quillin. Eshka had already gone over the wall. Zorath cursed. He followed Quillin down, and Quillin caught Eshka’s sleeve before the guards turned. Eshka grinned.`},
  {name:'an epithet after the name', cast:[['Aldric the Bold','Aldric'],['Queen Ysolde','Ysolde']],
    text:`Aldric the Bold was afraid of moths. Queen Ysolde knew this. “Open the window,” said Ysolde. Aldric opened it a finger’s width. The queen laughed. “Wider,” she told Aldric, and Queen Ysolde blew out the lamp.`},
  {name:'a duke by his land', cast:[['Duke of Harrow'],['Lady Pim','Pim']],
    text:`The Duke of Harrow lost at cards. Lady Pim won and hid it badly. “Again?” asked the Duke of Harrow. “I couldn’t,” said Lady Pim, shuffling. Pim always could.`},
  {name:'a family by surname', cast:[['Dora Finch','Dora']],
    text:`The Finches had owned the mill since the war. Dora Finch was the last of them. The Finch house had nine rooms, and Dora slept in the smallest. Everyone in the valley remembered the Finches. Few remembered Dora.`},
  {name:'journal prose', cast:[['Sam'],['Priyanka']],
    text:`Slept badly. Coffee with Sam at ten. He thinks I should call Priyanka before Friday. I said maybe. Work was slow. Called Priyanka from the train. She laughed at me, then she asked after Sam.`},
  {name:'thoughts and headings', cast:[['Maud'],['Edwin']],
    text:`# The Long Winter

Maud thought, Not again. Edwin was at the door with the wrong coat. She thought, Why him? “Come in,” Maud said. Edwin came in.

# What the River Took

“It took the bridge,” said Edwin. Maud nodded.`},
  {name:'letters and institutions', cast:[['Hollis']],
    text:`The FBI sent Hollis a letter. So did the Bank of England, and the University of Leeds, and the Harlow Trading Company. Hollis put them in a drawer. The Senate had voted. TV was dull. Hollis read the BBC website and went to bed.`},
  {name:'a list of names', cast:[['Ada'],['Bruno'],['Celia'],['Dmitri']],
    text:`There were four at the table: Ada, Bruno, Celia and Dmitri. Ada dealt. “Pass,” said Bruno. Celia raised. Dmitri looked at Celia, and Bruno looked at Ada, and they all looked at the clock.`},
  {name:'young and old', cast:[['Old Tom'],['Young Tom'],['Peg']],
    text:`Old Tom ran the ferry. Young Tom ran up debts. “Your father wants you,” Peg told Young Tom. Old Tom was sitting on the rope. “Leave us, Peg,” said Old Tom. Peg left, and Young Tom wished she hadn’t.`},
  {name:'junior', cast:[['Harlan Pruitt Jr.','Harlan','Harlan Pruitt','Pruitt'],['Vera']],
    text:`Harlan Pruitt Jr. wore his father’s watch. It had stopped. “What time is it, Harlan?” asked Vera. Pruitt looked at it anyway. “Four,” said Harlan. Vera laughed at Harlan Pruitt Jr. until he laughed too.`},
  {name:'a town with a person’s name', cast:[['Austin'],['Florence Webb','Florence']],
    text:`Florence Webb had never been to Paris. “You’d hate it,” said Austin. Florence asked Austin how he knew. Austin had been to Paris once, to Texas twice, and he said that Paris was louder. Florence believed him.`},
  {name:'the narrator’s own name', cast:[['Nell'],['Mr. Voight','Voight']],
    text:`My name is Nell. I was eleven when Mr. Voight came. He called me Nellie once and I didn’t answer. “Nell, then,” said Mr. Voight. Voight had a glass eye. He let me hold it.`},
  {name:'no people at all', cast:[],
    text:`The tide went out. Gulls walked where the boats had been. By Monday the harbor would freeze, as it had every January since the Ice Age. The moon came up over Norway. Nothing stirred. Snow fell on the North Sea and on the Baltic.`},
  {name:'similar given names', cast:[['Alice Moore','Alice'],['Alicia Moore','Alicia']],
    text:`Alice Moore signed for the parcel. It was addressed to Alicia Moore. “They always do that,” said Alicia. Alice tore the tape. “It’s for you, Alicia,” said Alice, and she kept half the chocolate.`},
  {name:'a speaker before a colon', cast:[['Mara'],['Joss']],
    text:`Mara: Did you lock it?
Joss: I thought you did.
Mara: Joss.
Joss: Mara, I thought you did.`},
  {name:'the same given name twice', cast:[['John Pike'],['John Ferris'],['Opal']],
    text:`There were two Johns in the band. John Pike played drums. John Ferris played nothing well. “Which John?” people asked, and Opal would say, “Not John Ferris.” Opal had loved John Pike since school. John Ferris had loved Opal for longer.`},
]

// Written after the rules above were settled and measured once before any of
// them changed again. See the numbers in cast.test.ts.
export const heldOut: Passage[] = [
  {name:'a crew', cast:[['Captain Ines Duarte','Ines Duarte','Duarte','Captain Duarte'],['Moss'],['Little Bit']],
    text:`Captain Ines Duarte slept with one boot on. Moss didn’t sleep at all. “Storm by six,” he told her. Duarte rolled over. “Tell Little Bit,” she said.
Little Bit was the cook. He had already tied down the pans. “I heard,” said Little Bit, before Moss could open his mouth. The Halcyon creaked.`},
  {name:'letters home', cast:[['Private Dunne','Dunne'],['Agnes']],
    text:`Dear Agnes, it has rained for nine days. Private Dunne says the river will be in the trench by Sunday. Dunne is from Leeds and has never seen a cow. I gave him your socks, Agnes. Don’t be angry. We leave for Ypres in the morning.`},
  {name:'noir', cast:[['Marlene Voss','Marlene','Miss Voss'],['Lieutenant Kopecky','Kopecky'],['Sal']],
    text:`Lieutenant Kopecky wanted the ledger. Marlene Voss wanted a drink. “Sal,” she said, and Sal poured. “Miss Voss,” said Kopecky, “the Bel Air Hotel burned down at midnight.” Marlene watched the ice. Kopecky watched Marlene.`},
  {name:'a classroom', cast:[['Ms. Okafor'],['Devon'],['Tilly'],['Raj']],
    text:`Ms. Okafor wrote the date on the board. Devon had forgotten his book again. “Share with Tilly,” said Ms. Okafor. Tilly slid hers across. At the back Raj drew a horse. It was the best horse in Year Six. “Raj,” said Ms. Okafor, without turning round.`},
  {name:'fantasy court', cast:[['King Hadrik','Hadrik'],['Mirelle'],['Lord Ashgrove','Ashgrove'],['Prince Tobin','Tobin']],
    text:`King Hadrik had not spoken since the feast. Lord Ashgrove read the terms aloud. All the grain from Eastmarch, and the Iron Gate, and Prince Tobin as a guest of the Orsk. “A hostage,” said Mirelle. “A guest,” said Ashgrove. Tobin looked at his father. Hadrik looked at the floor. Mirelle took Tobin’s hand.`},
  {name:'talking animals with articles', cast:[['Badger'],['Mole']],
    text:`Badger was at home, and Badger was never at home to visitors. Mole knocked anyway. The Wild Wood was very quiet. “Who is it this time?” said Badger. “It’s only me,” said Mole. A weasel looked out of a hole. Badger opened the door an inch, and Mole put his nose in it.`},
  {name:'a hospital', cast:[['Dr. Szymborska','Szymborska'],['Leo'],['Nurse Achebe','Achebe']],
    text:`Nurse Achebe drew the curtain. Leo was counting tiles. “Is it my heart?” he asked. Dr. Szymborska sat on the bed, which doctors never do. “It’s mostly your heart,” said Szymborska. Achebe checked the Tylenol against the chart. Leo began again at one.`},
  {name:'music', cast:[['Etta'],['Big Lou','Lou'],['Coltrane']],
    text:`Big Lou played bass. Etta sang when the rent was due. They opened with Coltrane and closed with the blues. “Slower,” Etta said. Big Lou went slower. Nobody at the Blue Room was listening except Lou.`},
  {name:'a will reading', cast:[['Mr. Thistlewood','Thistlewood'],['Constance Vane','Constance'],['Hugo Vane','Hugo']],
    text:`Mr. Thistlewood put on his glasses. Constance Vane took the good chair. Hugo Vane took the wall. “To my son Hugo,” read Mr. Thistlewood, “I leave my patience.” Constance laughed. Hope had made her careless. “And to Constance?” “The dog,” said Thistlewood. Hugo looked at the dog.`},
  {name:'the West', cast:[['Sheriff Tull','Tull'],['Abilene Jack','Jack'],['Hattie']],
    text:`Abilene Jack rode in on a mule. Sheriff Tull was asleep. “Jack,” said Hattie from the porch, “you’re three years late.” Jack took off his hat. Tull woke up. The only road out of Dry Creek ran past the jail, and Hattie was standing in it.`},
  {name:'a memoir', cast:[['Baba'],['Leyla'],['Mr. Hendricks']],
    text:`Baba drove a taxi in Rotterdam. On Fridays he drove Leyla and me to the sea. “Look,” Baba would say, “the same water.” Leyla said it wasn’t. Our landlord, Mr. Hendricks, collected stamps. Baba gave him every Turkish stamp we had.`},
  {name:'space', cast:[['Commander Yun','Yun'],['Petrov'],['Ada']],
    text:`Commander Yun shut off the alarm. The Kestrel was losing air. “How long?” asked Yun. “Forty minutes,” said Petrov. Ada was the ship, more or less. “Thirty-one,” said Ada. Petrov swore in Russian. They were two days from Titan and nine from Earth.`},
  {name:'a wedding', cast:[['Aoife'],['Ciarán'],['Father Brophy','Brophy'],['Aunt Dolores','Dolores']],
    text:`Aoife was late, which surprised nobody. Ciarán sweated. Father Brophy looked at his watch and then at the Lord. Aunt Dolores had brought a flask. “She’ll come,” said Aunt Dolores. Ciarán nodded. When the doors opened it was only the wind. Then it was Aoife.`},
  {name:'a script in a kitchen', script:true, cast:[['Bernadette'],['Uncle Pat','Pat'],['Cop 1'],['Cop 2']],
    text:`INT. KITCHEN - MORNING

BERNADETTE, 60, fries an egg. UNCLE PAT reads the Racing Post.

BERNADETTE
There's two men at the door.

UNCLE PAT
Tell them I died.

COP #1
We can hear you, Pat.

COP #2
(beat)
Morning, Bernadette.

SMASH CUT TO:

INT. POLICE CAR - DAY

Uncle Pat still has the egg.`},
  {name:'a diary', cast:[['Marta'],['Jonas'],['Dr. Feld']],
    text:`Tuesday. Marta came by with soup. We talked about Jonas, as usual. Jonas has a new flat in Leipzig and hasn’t called. Marta thinks I should write. Dr. Feld thinks I should walk. I read half of Middlemarch and fell asleep. Wednesday. Rain. Walked. Hated it. Told Marta.`},
  {name:'court', cast:[['Judge Alvarez','Alvarez'],['Ms. Pruett','Pruett'],['Danny Sills','Sills','Danny','Mr. Sills']],
    text:`Judge Alvarez leaned forward. “Mr. Sills, did you or did you not drive the Buick?” Danny Sills looked at his lawyer. Ms. Pruett shook her head. “I like the bus,” said Danny. Pruett closed her eyes. Alvarez wrote something down and underlined it.`},
  {name:'mythology', cast:[['Hermes'],['Persephone'],['Hades']],
    text:`Hermes brought the summons in winter. Persephone read it twice. “He misses you,” said Hermes. “He misses an audience,” said Persephone. Below them Hades had lit every lamp in the house. She could smell the oil. Persephone folded the paper, and Hermes offered her his arm.`},
  {name:'twins', cast:[['Cass'],['Cassidy Boone','Cassidy'],['Wyatt Boone','Wyatt']],
    text:`Cassidy Boone hated the photograph. Wyatt Boone had hung it in the hall. “Take it down,” said Cassidy. Wyatt didn’t. In the photograph stood their cousin Cass, holding a trout. “I like Cass,” said Wyatt. “Nobody likes Cass,” Cassidy said.`},
  {name:'weather and landmarks only', cast:[],
    text:`Fog covered the Golden Gate. The ferry from Sausalito was late, and Alcatraz was gone. Above Telegraph Hill the parrots argued. By Wednesday the Giants would be back and nobody would find a seat on BART. The Pacific did what it does.`},
  {name:'a cook and her knives', cast:[['Marisol'],['Chef Laurent','Laurent'],['Gabe']],
    text:`Chef Laurent threw the pan. It was French copper and it rang. “Again,” said Laurent. Marisol cracked another egg. Gabe pretended to count the Limoges. “Chef,” said Marisol, “it’s the stove.” Laurent looked at the stove. Gabe looked at Marisol. The stove went out.`},
  {name:'surnames that are words', cast:[['Hunter Price','Price','Hunter'],['Abigail Stone','Stone','Abigail']],
    text:`Hunter Price sold boats he didn’t own. Abigail Stone bought one. The price was fair. “Where is it?” Stone asked. Price pointed at the water. A stone skipped twice and sank. “It’s resting,” said Price. Stone kept the receipt.`},
  {name:'French names', cast:[['Madame Leclerc','Leclerc'],['Étienne'],['Monsieur Dufour','Dufour']],
    text:`Madame Leclerc kept the key under the Virgin. Étienne knew it. Monsieur Dufour knew that Étienne knew. “The stairs are wet,” said Madame Leclerc. Étienne went up them anyway. In the Rue Mouffetard the bells began, and Dufour counted them.`},
]
