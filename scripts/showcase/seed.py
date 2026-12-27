# Sample journal for screenshots: original prose, nobody's real writing.
# DONE=1 has the last words of today in the novel already, for pictures nobody types in,
# and earlier versions of it from this morning and the days before.
import datetime, json, os, random, re, sys, urllib.request, uuid
done = bool(os.environ.get("DONE"))
launch = re.fullmatch(r"(http://127\.0\.0\.1:[0-9]+)/#key=([0-9a-f]{64})", sys.stdin.read().strip())
if not launch:
    sys.exit("Pipe the temporary server's --launch-url into seed.py.")
base, key = launch.groups()
words = lambda t: len(re.findall(r"\S*\w\S*", t))
CH = [
("The Glass Orchard", """Tom came down out of the orchard with his good shirt full of apples. He had the tails gathered up under his chin and Ada could see, quite plainly, the little pink tuck of skin where the doctor had taken out his appendix. He'd made her wait in the hall for three hours that day. He wouldn't even let her in to give him his teeth.

"Get a pan," he said.

She got the roasting pan from the drawer under the stove. He stooped over it and let go of his shirt. One apple broke on the lip of the pan and the glass went all over the kitchen.

"I meant the deep one, Ada."

"Stand still, Tom. You've got some in your socks."

He looked down at his feet with an expression of such mild interest that she knew he'd been drinking up there again. She eased him onto the wood box and took his socks off one at a time, turning them inside out as she went. There was a good deal of blood on the second one. It came from a cut so fine she had to spread the skin of his heel with her thumbs to see it.

"What happened to my basket?"

He'd left it in the fork of the big tree, he said. He'd had the basket on his arm and the bottom had come away, all at once, which was why he'd had to take the shirt out of his pants. He held up his arm to show her how he'd had the basket.

Ada had woven that bottom herself in April, sitting out on the step in a patch of sun with a dishpan of wet willow between her feet. She'd made a poor job of it. Toward the end she'd got so sick of the feel of the stuff she'd cut the last six rods short rather than sit there another hour.

"Give us a hand up," he said.

She put his bare foot in her lap. "In a minute.\""""),
("The Ledger", """The man from the glassworks paid by weight. He brought his own scales in a green baize bag and a supply of little pink tickets, numbered, with a hole at one end for a string. Ada had a whole drawer of them. On a wet day when there was nothing to do in the rows she liked to get them out and check his arithmetic.

She found a mistake on the ticket for the last Friday in May. It had rained so hard that morning she'd been glad to take the afternoon off. He'd paid them twice for a load of windfalls. She worked it out again on the back of an envelope and got the same answer.

---

In the ledger, against that Friday, Tom had written *paid in full* in his beautiful sloping hand. The tail of the f ran down into June."""),
("Hail", """At the first rattle on the skylight Tom went to the window. The hens were trying to get in under the car.

"How much did he give you for the windfalls?" Ada asked.

Tom had gone a little deaf in the ear nearest her. On bad days she could say almost anything to him on that side. She could have let it go. Instead she walked around to his other side and asked him again.

"Which lot?"

Outside, a long branch came down across the hood of the car. The noise of the hail on the glass leaves was terrific now. He cupped his hands around his mouth and shouted it like a man on a far pier."""),
("Seeds", """After supper they went up to look for the basket. Ada found the hoop first, hanging where he said it would be. Farther up the hill a drift of seeds had collected in the hollow his boot made every morning when he stepped over the fence.

The ground was still warm under the ice. She got down on her knees to scoop them up. Tom held his shirt out for her again."""),
# “Lena”, “The Cold Frame” and “Barney” only ever say “the old man”. His column in the Cast table has to go empty there.
("The Hill Road", """The hill road had gone soft again and they left the car at the bottom. Ada carried the basket. Tom carried the ladder on his shoulder with his head through the rungs, which he said was how you did it, and she walked well behind him on the turns.

“You’re dropping,” she said.

He stopped and the ladder went on a little without him. There were three seeds in the road, green ones, no bigger than lentils. She picked them up and put them in her glove.

At the top gate Tom set the ladder down and looked back the way they’d come. You could see the glassworks from there, and the river, and Mr. Pell’s van going very slowly along beside it with one door open.

“He’s early,” Tom said.

“He’s lost,” said Ada. “He’s been lost since the bridge.”

They watched the van stop. A small man got out and turned a map around several times on the hood. Ada thought of calling down to him, and then she thought of the pink tickets, and the envelope in the drawer with her sum on the back.

“Let him find it,” she said. “It’s good for him.”

Tom laughed so hard he had to sit on the ladder."""),
("Winter Pruning", """You prune glass in the cold, when it’s least likely to bend. Tom had told her this the first winter and Ada had written it down on the inside of the pantry door, under the number for the vet.

He went up with the little saw. She stood below and held a blanket out by two corners, with the other two tied to the fence.

“Ready?”

“I’ve been ready since breakfast, Tom.”

The first twig came down turning and rang once against the ladder. She caught it. It was clear all the way through, with one bubble near the thick end, as if somebody had been about to say something.

They did the low trees before lunch and the tall ones after. By four o’clock the light was coming in flat under the branches and the whole hill had gone the color of weak tea. Ada’s arms hurt. She had eleven good twigs in the blanket and one that had snapped.

“That’s a bad one,” Tom said, looking at it. “That’s from the year we went to your sister’s.”

She turned it over. She couldn’t see anything wrong with it at all."""),
("Lena", """Lena came on the bus with a suitcase that wasn’t hers. It had somebody else’s initials on it and a strap that she had to hold shut with her knee while she looked for her ticket.

Nobody was at the stop. There was a bench, and a dog asleep under the bench, and after a quarter of an hour there was an old man with a wheelbarrow.

“Is that all you’ve got?” the old man said.

“I was told a month.”

He put the suitcase in the wheelbarrow and then, after some thought, his hat on top of the suitcase. They went up through the town like that. At the hardware store the old man stopped to look at a hinge in the window. He looked at it for so long that Lena read all the prices.

Ada was at the gate with flour on her sleeves. She held Lena’s face in both hands and turned it to the light, first one side and then the other.

“You’re your mother exactly,” Ada said. “Don’t let him show you the trees until you’ve eaten.”

But the old man had gone on ahead with the wheelbarrow, and they could hear the hat blowing down the hill."""),
("The Cold Frame", """Her job was the cold frame. Every morning Lena lifted the lid and counted, and every morning she wrote the number on a slip of paper and put it under the sugar bowl for Ada.

Forty-one. Forty-one. Forty.

“They don’t all take,” the old man said. He was eating toast over the sink. “Don’t go by the number.”

“What do I go by?”

He thought about it. He had butter on his thumb and he looked around for somewhere to put it. “Lie down next to them,” he said.

---

She thought it was a joke until the Thursday. It had been clear all night and there was frost on the inside of the lid. Lena lay down on a feed sack with her ear against the wood, feeling like an idiot, and heard them. It was the sound a glass makes when you’ve finished with it and somebody else is still running a finger around the rim.

She stayed there until Ada called her for lunch. On the slip she wrote forty, and then, because it didn’t seem like enough, she wrote all well."""),
("Barney", """The dog from the bus stop turned up on a Sunday and lay down in the kitchen doorway, where everybody had to step over him.

“Whose is he?” said Lena.

“He’s from the hardware store,” Ada said. “He’s called Barney. He’ll go home when he’s hungry.”

Barney ate half a loaf and went back to the doorway.

In the evening the old man took his coat down and Barney got up as if they’d arranged it. Lena watched the two of them from the step, going up between the rows, the old man with his hands behind him and the dog with his nose about an inch from the ground. Whenever something fell, Barney stopped. He never touched it. He stood with one foot up until the old man came and put it in his pocket.

“He’ll have to have a blanket,” Lena said.

Ada was drying the same plate she’d been drying for some time. “He has one,” she said. “He’s had one since Friday. I put it behind the stove.”"""),
("Paid in Full", """Mr. Pell came back in March with the green baize bag and a new van. He set his scales on the kitchen table and Ada set the envelope next to them.

“What’s this?”

“That’s the last Friday in May,” said Ada.

Pell read it with his finger. He had very clean hands for a man in his line of work. Lena, who was supposed to be peeling potatoes, had stopped.

“You’ve been carrying this since May?”

“Tom has,” Ada said. “I only found it.”

Tom was looking out of the window at the new van. The tips of his ears had gone red. Pell turned the envelope over, and then he took out a pencil and did the sum again himself on the other side, moving his lips.

“Well,” he said in the end. “Then I owe you an apology, because it was three times.”

Nobody said anything. Barney got up, turned around once and lay down on Mr. Pell’s foot."""),
("Thaw", """It went in an afternoon. At noon you could still walk on the pond, and at three Tom came in wet to the knee and very pleased about it.

They took the lid off the cold frame together. Lena counted out loud and Ada counted under her breath, and they got different numbers, and Tom said it didn’t matter, there was room for either.

They planted along the fence, where the hollow was. Ada made the holes with the handle of a spoon. Lena put in the seeds, one at a time, thin end down. Tom came along behind with the watering can and Barney came along behind Tom.

“How long before you can see anything?” Lena asked.

“You’ll be thirty,” said Tom.

“Tom.”

“Twenty-eight, then.”

Ada sat back on her heels. The snow was going off the roof of the shed in long wet sheets, and from the top of the hill, where there was nobody, came a sound like someone putting away the good glasses."""),
("Windfalls", """The bus was at ten past nine. Lena had the suitcase packed by six, with a new strap on it that Ada had cut from an old bridle, and she took her coffee up the hill.

Tom was already there. He was sitting on the ladder with his boots off.

“I was going to say goodbye to the trees,” Lena said.

“Go on, then. I won’t listen.”

She went along the row and touched them. They were warm on the side where the sun was. When she got back there was an apple on the bottom rung, a small one, green at the stalk, with a bubble in it.

“That’s a windfall,” Tom said. “I can’t sell that.”

She held it up. You could see the house in it, and the gate, all of it upside down, and Ada coming up the path with a hat in her hand."""),
]
STORY = """For most of April we had to climb over a ewe to get the mail. She'd started across the path on the last day of March, when the sheep were still going about a foot a day. By Easter you had to put a stick in beside a hoof and come back after lunch to see any difference.

My brother leaned his bike on her for the whole weekend and forgot about it until it was Monday. By then it was lying in the ditch outside. Dad saw it on the way to work.

We were halfway through dinner when he came in and asked my brother if he thought five dollars would cover a trip to the vet.

"What for?" I said.

"Your brother," he said, and hung his coat up."""
TODAY = """I owe the guy at the laundromat four bucks. I went in for quarters yesterday and halfway home I realized I still had the five in my hand. So wait, I owe him five. Put it in the pocket with the keys before I forget.

I was up at ten after five because somebody downstairs was trying to get a couch around the turn in the stairs. At least I think it was a couch. A lot of very polite discussion about which end to lift and then this horrible ripping sound.

Read the kitchen bit again. I like Tom sitting there with one sock on. I had to look up whether you can actually weave the bottom of a basket separately and now I have about eleven tabs open and a fairly strong urge to buy some willow.

Need to call the library back about March. I said yes to the reading without checking when Ruth gets in. Where did I put that email?

Also buy coffee. The stuff in the freezer is decaf, I checked twice this morning in case I'd read it wrong."""
# Typed the way people type, printed the way books are.
def curl(text):
    text = re.sub(r'(^|[\s(])"', "\\1“", text)
    return text.replace('"', "”").replace("'", "’")
CH = [(title, curl(text)) for title, text in CH]
LAST = " Tom said the hens would come out when they were ready. He said it twice, once to her and once to the car. Ada put the envelope back in the drawer with the others."
# Today ends on an uneven number, 812 words. The same one on the journal page and in the novel can only be one count.
NOVEL_TODAY = 530 + (words(LAST) + 62 if done else 0)
if done: CH = [(title, text + LAST if title == "The Ledger" else text) for title, text in CH]
STORY, TODAY = curl(STORY), curl(TODAY)
POOL = """Ruth called from the parking lot at work to ask if I remembered the name of our second grade teacher. I could see his belt buckle, the big brass one with the fish on it, and for a minute I could even smell the inside of his car. We used to get a ride home with him on Thursdays. Mr. Bell? I told her I’d call back.

I’ve been sitting here for a good ten minutes with one hand on the mouse. The only thing I’ve done is move the little arrow out of the way of the words. I could go and get dressed I guess. I don’t know why going out for milk seems like such an undertaking lately. I can see the store from here.

The lady at the post office asked how the book was coming along and I said fine, thanks, and then I asked how hers was coming along. She’s writing a thing about the local baseball team with her dad. I had completely forgotten this and was just being funny so it’s lucky I asked.

Got the sewing machine out to fix the hem on the blue pants and there was still red thread in it from the curtains in the old place. That’s how long it’s been. Had to look at the diagram for how to get the bottom thread up through the little hole. Half an hour and the pants are still on the chair.

Maybe the kitchen door opens the other way. I keep getting Ada stuck behind it when she goes to get the broom. It’s perfectly possible to get a broom out of a kitchen without making a big deal of it and yet here we are again. I’ll draw it on the back of the gas bill.

An entire bag of carrots in the fridge that I bought because I was going to make soup. I suppose I could still make soup. Would be a good way to use up the rest of that ginger too if it hasn’t gone all stringy inside. Find the big pot. Did I lend it to somebody?

I’d like to get to the pool before the lessons start. Last time I went in the afternoon and had to share a lane with a man who did a sort of sideways breaststroke and kicked me in the ear. He was very apologetic. I said I was fine and went and sat in the changing room for ages.

Left a message for the dentist. I hate the bit where you have to say your phone number and then you get to the end and you’re not sure you said it right so you say the whole thing again a bit slower. And I said love you at the end. Oh well.

Had a dream about trying to carry a plate of spaghetti onto a bus. I knew the driver and he was going to let me on if I could get the plate through the slot where the money goes. I woke up still trying to work out if I could tip it on its side.

The upstairs kid has started practicing a different piece. I miss the old one a little which is ridiculous considering how much I complained. It had a bit in the middle where the left hand went down and down and then stopped and you could hear him counting out loud through the floor.

Note for later, the library copy of the book on fruit trees has a map folded into a pocket at the back. Ask if they’ll let me take it out to make a copy. I tried taking a picture with my phone and all I got was the reflection of the light fixture in the plastic.

I wish I could remember the joke Dad told at the wedding. Something about a length of hose and a man who’d been out fishing all day. I remember the look on my mother’s face when he stood up again after we’d all sat down to eat. She was still holding the bread basket.

Put the sheets back on the bed inside out. I noticed when I got in and could feel the seam against my foot and I was so tired I just moved my foot. I’m writing this down because I know I’ll forget about it until I get back into bed tonight.

There’s a little patch of wall behind the bookcase that I didn’t paint. You can see it from the hall if you’re standing at exactly the right angle which is unfortunately the angle you stand at when you come in and take off your shoes. Easier to move the bookcase over an inch.

Keep wanting to give Tom a dog. Then I’d have to remember where the dog was every time he went anywhere. Maybe one of the neighbors has a dog that comes over when he’s cooking. I have the name already of course. Barney. After the dog that used to sleep in the doorway of the hardware store.

I’m supposed to bring something to eat on Friday and all I can think of is those little sandwiches with the crusts cut off. There’s a whole box of toothpicks in the drawer with the birthday candles. I could put an olive on each one. Is that a terrible idea? I’d eat about six of them.

Somebody took the broken fan I put out by the trash and left the cord neatly coiled up on top of the bin. I keep thinking about what they could possibly want with the rest of it. A prop for a play maybe. It was quite a nice shade of green under all that dust.

Had to stop in the middle of a sentence to go and sign for a package for next door. I was hoping it was the new cord for the iron. It’s on the mat now and I’ve already tripped over it twice. I wonder if they’d mind if I just put it in the hall outside their door. Probably. It says fragile all over it.

I really should write down what I spend at the market. I go with twenty dollars thinking that’s plenty and then I get to the last stall and have to count out pennies for a bunch of parsley. It’s the cheese I think. I never ask how much it is until they’ve cut it.

Tried reading a few pages out loud at the desk and felt like an idiot so I took them into the bathroom and ran the water. There are four sentences in a row that start with she. It sounds all right to me until the fourth one. I can probably just cross that one out.

Walked home past the school and there was a little boy at the fence trying to get a mitten back onto the hand of a much smaller boy. Each time he got it on the little one would hold his hand straight up and shake it until the mitten fell off. I nearly missed the light watching them.

The calendar is still on the wrong month. I like the picture of the two men in the boat and the next one is a close up of a mushroom. I could cut the boat out and stick it over the mushroom. Or just leave it and be wrong about what day it is.

I need a better place to keep the pages I’ve printed out. I’ve got two different versions of the same chapter in the pile by the bed and I spent a good part of last night making exactly the same corrections I made last week. At least I still agree with myself about the first paragraph.

Can’t find the spare key. I looked in the sugar bowl which is where my grandmother kept hers and where I have never in my life kept a key. I did find a couple of rubber bands in there though. Going to empty the pockets of all the coats before I go out.""".split("\n\n")
# Some days come out clipped and others run on, so that the strip of sentence lengths in Stats has
# hills in it. The mood goes from -1, clipped, to 1. The words stay readable either way.
plain = lambda paragraph: words(paragraph) / len(re.findall(r"[.?!](?:\s|$)", paragraph))
BY_LENGTH = sorted(POOL, key=plain)
def page(n, mood):
    out, middle = [], (mood + 1) / 2 * len(POOL)
    for paragraph in sorted(POOL, key=lambda p: abs(BY_LENGTH.index(p) - middle) + random.uniform(0, 9)):
        if mood < -.5: paragraph = re.sub(r",? (and|but|so) (?=I|it|he|she|then|the)", lambda m: ". " + m[1].title() + " " if random.random() < -mood else m[0], paragraph)
        else: paragraph = re.sub(r"\. (?=(?:I|It|He|She|There|They|The)\b)", lambda m: ", and " if random.random() < (mood + .5) / 2 else m[0], paragraph)
        out.append(paragraph)
        if sum(map(words, out)) >= n: break
    over = sum(map(words, out)) - n
    if over > 0: out[-1] = " ".join(out[-1].split(" ")[:-over]) or out[-1]
    return "\n\n".join(out)
def moods():
    while True:
        mood = random.uniform(-1, 1)
        yield from [mood] * random.randint(1, 6)
# The finished novel. Three chapters are as short as they are above, because the pictures show how
# they end. The rest have another 3,000 words that are only ever counted, so those are shuffled
# from the sentences above. Each chapter has a cast, a share of dialogue and a sentence length.
LONG = """The Glass Orchard|Ada 5 Tom 6|The Ledger|Ada 6 Tom 3 Pell 2|Hail|Tom 5 Ada 4|Seeds|Ada 5 Tom 4|The Glassworks|Pell 6 Tom 3 Ada 1
Market Day|Ada 6 Pell 2 Tom 2|The Hill Road|Tom 6 Ada 4 Pell 2|Winter Pruning|Tom 5 Ada 5|The Pantry Door|Ada 7 Tom 2|A Letter from Lena|I
Lena|Lena 7 Ada 3|The Cold Frame|Lena 7 Ada 2|Barney|Barney 5 Lena 6 Ada 3|The Hardware Store|Tom 6 Barney 3 Lena 2|River Ice|Lena 5 Tom 4 Barney 2
Paid in Full|Pell 5 Ada 6 Tom 2 Lena 2|The Second Letter|I|The Spare Room|Lena 6 Ada 4|Thaw|Tom 5 Lena 5 Ada 4 Barney 2|Mr. Pell’s Van|Pell 7 Tom 3
The Choir|Ada 6 Lena 3|Bees|Tom 6 Lena 3 Barney 1|The Auction|Pell 5 Ada 4 Tom 4|The Third Letter|I|Dry Summer|Ada 5 Tom 4 Barney 2
Eleven Twigs|Tom 6 Ada 3|The Blue Ladder|Lena 5 Tom 5|First Picking|Ada 5 Tom 5 Lena 4 Pell 1|Barney Goes Home|Barney 6 Lena 5 Ada 2|The Last Letter|I
Frost|Ada 6 Tom 3|Windfalls|Lena 6 Tom 5 Ada 3""".replace("\n", "|").split("|")
def shorten(text, n): return text[:[m.end() for m in re.finditer(r"\S*\w\S*", text)][n - 1]]
def sentences(text): return re.findall(r"(?:Mr\.|[^.?!])+[.?!]+[”’]?\s*", re.sub(r"\s*(---|\*)\s*", " ", text))
SPOKEN = [x for _, t in CH for x in t.split("\n\n") if "“" in x and words(x) < 45]
TOLD = [x.strip() for _, t in CH for para in t.split("\n\n") if "“" not in para for x in sentences(para)]
HOME = {"Dad": "Tom", "Ruth": "Ada", "Bell": "Pell"}
OWN = [re.sub(r"\b(Dad|Ruth|Bell)\b", lambda m: HOME[m[0]], x.strip()) for para in POOL + STORY.split("\n\n") if "“" not in para for x in sentences(para)]
# What a finished picture shows of the short story and of “Hail”. The sentences above stay as they are, because the
# rest of the novel is shuffled from them.
if done: STORY = curl("""For most of April we had to climb over a ewe to get the mail. She'd started across the path on the last day of March, when the sheep were still going about a foot a day. By Easter you had to put a stick in beside a hoof and come back after lunch to see any difference.

My brother leaned his bike on her the first weekend. When he went back for it on Monday she'd moved about a foot, and the bike was in the ditch. Dad saw it on his way home from work.

We were halfway through dinner when he came in and asked whose idea that was.

"The sheep's," my brother said.

Dad thought about it and hung his coat up.""")
HAIL = curl("""It stopped all at once. There was a drip off the gutter, and then there were the hens, coming out from under the car one at a time as if nothing had been said.

"The Tuesday lot," Ada said, in her ordinary voice.

"Eleven dollars."

She looked at him. "You heard that."

"I heard it the first time," said Tom. He had his coat on already. "I wanted to see if you'd go all the way around."

Up the hill something slid off a branch and broke. They both waited, but it was only the one. He took the bucket down from its nail and held the door for her.""")
NAME = re.compile(r"\bMr\. Pell\b|\b(?:Tom|Ada|Lena|Barney|Pell)\b")
def scenes(size, cast, count):
    letter = cast == "I"
    names = {} if letter else dict(zip(cast.split()[::2], map(int, cast.split()[1::2])))
    who = lambda _: random.choices(list(names), names.values())[0].replace("Pell", "Mr. Pell")
    talk, long, out, n, scene = 0 if letter else random.uniform(.35, .8), random.uniform(.05, .45), [], 0, 1
    while n < size:
        if random.random() < talk: text = random.choice(SPOKEN)
        else:
            told = random.sample(OWN if letter else TOLD, random.randint(2, 6))
            # A passage of short sentences now and then, and a long one.
            if random.random() < .3: told = sorted(told, key=words)[:3]
            text = " ".join(told)
            while random.random() < long: text = re.sub(r"\. (?=(He|She|It|There|They|The|I)\b)", lambda _: ", and ", text, count=1)
        if not letter: text = NAME.sub(who, text)
        out.append(text); n += words(text)
        if n > size * scene / count and scene < count and n < size: out.append("---"); scene += 1
    return "\n\n".join(out)
# The Cold Frame ends with the scenes above, for the picture of the long page. The outline beside it
# shows how the other scenes start.
STARTS = ["It rained for the whole of Lena’s first week.", "By the second Sunday Lena knew where everything was kept."]
# With the 34 words capture.mjs types, the novel is 100,000 words long. A chapter near the end makes up the difference.
SIZE = 100000 - (0 if done else 34)
# A seed of their own, so that they are the same on every date. This one puts The Hill Road on a
# left-hand page of the PDF, opposite Winter Pruning.
random.seed(10)
start, chapters = dict(CH), []
for title, cast in zip(LONG[::2], LONG[1::2]):
    text = scenes(int(random.randint(2650, 4400) * (1 if len(chapters) < 8 else .945)), cast, random.randint(2, 5) if title != "The Cold Frame" else 2)
    # Lena, The Cold Frame and Barney only ever say “the old man”.
    if title in ("Lena", "The Cold Frame", "Barney"): text = text.replace("Barney", "the old man", 9)
    if title == "The Cold Frame": text = "\n\n---\n\n".join([a + "\n\n" + b for a, b in zip(STARTS, text.split("\n\n---\n\n"))] + [start[title]])
    elif title in start:
        # A real second scene, and as many words fewer at the end.
        if done and title == "Hail": text = HAIL + "\n\n---\n\n" + shorten(text, words(text) - words(HAIL))
        text = start[title] + "\n\n---\n\n" + text
    chapters.append((title, start[title] if title in ("The Ledger", "The Hill Road", "Winter Pruning") else text))
random.seed(11)
title, text = chapters[-2]
over = sum(words(x) for _, x in chapters) - SIZE
if not 0 <= over < words(text) - 1000: sys.exit(f"The novel is {over} words over. Change the .945 above.")
chapters[-2] = title, shorten(text, words(text) - over)
now = datetime.datetime.now(); ms = lambda d: int(d.timestamp() * 1000)
today = datetime.date.today(); entries = []; drafts = []
day = lambda back: today - datetime.timedelta(days=back)
def manuscript(title, kind, chapters, back=0):
    rows = [{"id": str(uuid.uuid4()), "title": t, "text": x, "written": words(x)} for t, x in chapters]
    return {"id": str(uuid.uuid4()), "title": title, "kind": kind, "revision": 1, "updatedAt": ms(now) - 86400000 * back, "archived": False,
            "chapters": rows, "written": sum(c["written"] for c in rows)}
def entry(d, text, hour, project=0, speed=(26, 40), later=None):
    n = words(text) + project; at = start = ms(datetime.datetime(d.year, d.month, d.day, hour, random.randint(0, 50)))
    # A slow start, then a pace that wanders, with a pause now and then.
    count = active = breaks = 0; timeline = [[start, 0]]; met = {}; pace = random.uniform(*speed)
    while count < n:
        at += 60000; active += 60000
        if active > 360000 and random.random() < .05:
            at += random.randint(4, 6 if later else 11) * 60000; breaks += 1
        if later and count > n * .58:
            at = ms(datetime.datetime(d.year, d.month, d.day, later, 12)); breaks += 1; later = None
        gain = random.gauss(pace * (.35 if active < 240000 else 1), 9)
        # Slower writers stop to think, and cross things out.
        if speed[1] < 26: gain = random.choices([gain * 1.5, 0, -random.randint(4, 16)], [68, 25, 7])[0]
        count = min(n, max(0, count + (max(1, int(gain)) if speed[1] >= 26 else int(gain))))
        timeline.append([at, count])
        if count >= 750 and not met: met = {"completedAt": at, "timeTo750Ms": active}
    return {"date": d.isoformat(), "text": text, "goal": 750, "projectWords": project, "timeline": timeline, "revision": 1,
            "updatedAt": at, "activeMs": active, "breaks": breaks, "completedAt": None, "timeTo750Ms": None, **met, "startedAt": start, "peakWords": n}
def draft(back, book, chapter, text, gained, total, size):
    drafts.append({"date": day(back).isoformat(), "projectId": book["id"], "chapterId": chapter["id"], "projectTitle": book["title"],
                   "title": chapter["title"], "text": text, "updatedAt": ms(datetime.datetime.combine(day(back), datetime.time(9))),
                   "entered": gained, "growth": gained, "projectWords": total, "projectSize": size})
# Somebody who started 250 days ago and misses about a quarter of them. The last gap is a
# weekend one to two weeks back, so today's streak has its swallow but no kingfisher yet.
sunday = next(back for back in range(7, 14) if day(back).weekday() == 6)
away = {sunday, sunday + 1, *range(60, 70)}
for back in range(sunday + 2, 250):
    if random.random() < .07 + back / 1250 + (.12 if day(back).weekday() > 4 else 0): away.add(back)
kept = [back for back in range(249, 0, -1) if back not in away]
hour = lambda: random.choices([6, 7, 8, 9, 12, 17, 21, 22], [22, 34, 16, 6, 4, 4, 8, 6])[0]
book = manuscript("The Glass Orchard", "book", chapters)
book["target"] = {"words": 120000, "mode": "atLeast"}
story = manuscript("Getting the Mail", "story", [("", STORY)] + [("", scenes(random.randint(420, 1100), "I", 1)) for _ in range(6)], 74)
other = manuscript("Lost Property", "story", [("", scenes(random.randint(420, 1100), "Ada 4 Pell 5", 1)) for _ in range(9)], 139)
books = [book, story, other]
# The stories take a fortnight each, today 530 words go in the book, and it gets a share of all the other days.
spells = {id(story): [b for b in kept if 74 <= b < 84], id(other): [b for b in kept if 139 <= b < 152]}
spells[id(book)] = [b for b in kept if not any(b in spell for spell in spells.values())]
# One day in the last two or three weeks fell short, for a pale square in the calendar.
gains = {}; short = next(back for back in kept[::-1] if back > sunday + 3)
for work in books:
    spell = spells[id(work)]; whole = work["written"] - (NOVEL_TODAY if work is book else 0)
    share = [2 if back == 5 else .3 if back == short else random.choice([.3, .5, .8, 1, 1, 1.2, 1.7]) for back in spell]
    plan = [int(whole * x / sum(share)) for x in share]; plan[-1] += whole - sum(plan)
    if work is book: spell, plan = spell + [0], plan + [NOVEL_TODAY]
    rows = iter(work["chapters"]); chapter = next(rows); had = size = 0
    for back, left in zip(spell, plan):
        gains[back] = total = left
        while left:
            step = min(left, chapter["written"] - had); had += step; left -= step; size += step
            if step: draft(back, work, chapter, shorten(chapter["text"], had), step, total - left, size)
            if had == chapter["written"] and left: chapter = next(rows); had = 0
for back, mood in zip(kept, moods()):
    aim = random.choice([330, 480, 610]) if back == short or back > sunday and random.random() < .1 + back / 900 else random.choice([760, 810, 880, 950, 1040, 1130, 1280, 1460])
    # A little more this month than last, which is what Stats says above the calendar.
    if done and back < today.day: aim += 140
    # The day in the picture of the Daily page has a morning and an evening.
    shown = back == 5
    journal = 1486 - gains[back] if shown else max(aim - gains[back], random.choice([160, 240, 330, 420]))
    entries.append(entry(day(back), page(journal, mood), 7 if shown else hour(), gains[back], (13, 14) if shown else (15, 22), 20 if shown else None))
# This morning's work on the book, on top of the journal page. Once capture.mjs has typed the last 34 words,
# today has 750 and the novel 100,000.
entries.append(entry(today, TODAY, 7, NOVEL_TODAY))
backup = {"version": 1, "entries": entries, "projects": books, "dayDrafts": drafts}
if done:
    # Each version is the novel without the words that came after it.
    earlier, last = [], book["chapters"][-1]
    for n, (back, hour, minute, less) in enumerate([(3, 21, 14, 1900), (2, 21, 40, 1310), (1, 22, 5, 564), (0, 7, 12, 430), (0, 7, 48, 260), (0, 8, 31, 120), (0, 9, 5, 34)]):
        rows = [*book["chapters"][:-1], {**last, "text": shorten(last["text"], last["written"] - less), "written": last["written"] - less}]
        earlier.append({**book, "revision": 40 + n, "updatedAt": ms(datetime.datetime.combine(day(back), datetime.time(hour, minute))),
                        "chapters": rows, "written": book["written"] - less})
    # The short story has a few too. Opened, one shows how it begins, which the novel can't in a store picture.
    drafts_of_story, last = [], story["chapters"][-1]
    for n, (back, hour, minute, second, less) in enumerate([(2, 20, 52, 17, 390), (1, 21, 26, 41, 214), (0, 7, 3, 29, 58)]):
        rows = [*story["chapters"][:-1], {**last, "text": shorten(last["text"], last["written"] - less), "written": last["written"] - less}]
        drafts_of_story.append({**story, "revision": 11 + n, "updatedAt": ms(datetime.datetime.combine(day(back), datetime.time(hour, minute, second))),
                                "chapters": rows, "written": story["written"] - less})
    story.update(revision=14, updatedAt=ms(datetime.datetime.combine(today, datetime.time(7, 9, 6))))
    book.update(revision=47, updatedAt=ms(datetime.datetime.combine(today, datetime.time(9, 30))))
    # The app has no dates for what a manuscript has reached, and gives those badges on the day it first looks. Here it
    # was there all along, so each has the day on which the drafts got that far.
    earned, sizes, long = {}, {}, {}
    for d in sorted(drafts, key=lambda d: d["date"]):
        size = sizes[d["projectId"]] = max(sizes.get(d["projectId"], 0), d["projectSize"])
        if words(d["text"]) >= 100: long.setdefault(d["projectId"], set()).add(d["chapterId"])
        reached = {key: size >= n for key, n in dict(acorn=1000, sapling=10000, novella=25000, novel=80000, epic=100000).items()}
        reached |= {"mighty-oak": size >= 50000, "small-library": sum(n >= 100 for n in sizes.values()) >= 3,
                    "swan": len(long.get(book["id"], ())) >= 10, "cartographer": len(long.get(book["id"], ())) >= 20,
                    "storyteller": size >= 500 and d["projectId"] != book["id"]}
        for name, met in reached.items():
            if met: earned.setdefault(name, d["date"])
    backup["earned"] = earned
    backup.update(version=2, revisions=[], projectRevisions=earlier + drafts_of_story)
body = json.dumps(backup).encode()
req = urllib.request.Request(base + "/api/import", body, {"Content-Type": "application/json", "X-Wordhoard-Key": key})
print(urllib.request.urlopen(req).read().decode())
