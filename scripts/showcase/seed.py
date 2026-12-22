# Sample journal for screenshots: original prose, nobody's real writing.
import json, urllib.request, uuid, random, datetime, sys, re
launch = re.fullmatch(r"(http://127\.0\.0\.1:[0-9]+)/#key=([0-9a-f]{64})", sys.stdin.read().strip())
if not launch:
    sys.exit("Pipe the temporary server's --launch-url into seed.py.")
base, key = launch.groups()
random.seed(11)
words = lambda t: len(re.findall(r"\S+", t))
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

In the ledger, against that Friday, Tom had written *paid in full* in his beautiful sloping hand. The tail of the f ran down into June."""),
("Hail", """At the first rattle on the skylight Tom went to the window. The hens were trying to get in under the car.

"How much did he give you for the windfalls?" Ada asked.

Tom had gone a little deaf in the ear nearest her. On bad days she could say almost anything to him on that side. She could have let it go. Instead she walked around to his other side and asked him again.

"Which lot?"

Outside, a long branch came down across the hood of the car. The noise of the hail on the glass leaves was terrific now. He put his mouth to her ear and she felt his lower lip catch on her earring."""),
("Seeds", """After supper they went up to look for the basket. Ada found the hoop first, hanging where he said it would be. Farther up the hill a drift of seeds had collected in the hollow his boot made every morning when he stepped over the fence.

The ground was still warm under the ice. She got down on her knees to scoop them up. Tom held his shirt out for her again."""),
("The Hill Road", ""),
("Winter Pruning", ""),
]
STORY = """For most of April we had to climb over a ewe to get the mail. She'd started across the path on the last day of March, when the sheep were still going about a foot a day. By Easter you had to put a stick in beside a hoof and come back after lunch to see any difference.

My brother got five dollars from a man in a van for a photograph of himself sitting on her. You could see our house number in the picture. Dad saw it in the paper at work.

We were halfway through dinner when he came in and asked my brother if he thought five dollars would cover a trip to the vet.

"What for?" I said.

"Your brother," he said, and hung his coat up."""
TODAY = """I owe the guy at the laundromat four bucks. I went in for quarters yesterday and halfway home I realized I still had the five in my hand. So wait, I owe him five. Put it in the pocket with the keys before I forget.

I was up at ten after five because somebody downstairs was trying to get a couch around the turn in the stairs. At least I think it was a couch. A lot of very polite discussion about which end to lift and then this horrible ripping sound.

Read the kitchen bit again. I like Tom sitting there with one sock on. I had to look up whether you can actually weave the bottom of a basket separately and now I have about eleven tabs open and a fairly strong urge to buy some willow.

Need to call the library back about March. I said yes to the reading without checking when Ruth gets in. Where did I put that email?

Also buy coffee. The stuff in the freezer is decaf, I checked twice this morning in case I'd read it wrong."""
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
def page(n):
    out = []
    for paragraph in random.sample(POOL, len(POOL)):
        out.append(paragraph)
        if sum(map(words, out)) >= n: break
    return "\n\n".join(out)
now = datetime.datetime.now(); ms = lambda d: int(d.timestamp() * 1000)
def chapters(): return [{"id": str(uuid.uuid4()), "title": t, "text": x, "written": words(x)} for t, x in CH]
book_ch = chapters()
book = {"id": str(uuid.uuid4()), "title": "The Glass Orchard", "kind": "book", "revision": 1, "updatedAt": ms(now), "archived": False,
        "chapters": book_ch, "written": sum(c["written"] for c in book_ch)}
story = {"id": str(uuid.uuid4()), "title": "Slow Sheep", "kind": "story", "revision": 1, "updatedAt": ms(now) - 86400000 * 3, "archived": False,
         "chapters": [{"id": str(uuid.uuid4()), "title": "", "text": STORY, "written": words(STORY)}], "written": words(STORY)}
today = datetime.date.today(); entries = []
def entry(d, text, hour):
    n = words(text); start = ms(datetime.datetime(d.year, d.month, d.day, hour, random.randint(0, 50)))
    minutes = max(8, n // 33); tl = [[start + i * 60000, int(n * i / minutes)] for i in range(minutes + 1)]
    done = n >= 750
    return {"date": d.isoformat(), "text": text, "goal": 750, "projectWords": 0, "timeline": tl, "revision": 1,
            "updatedAt": start + minutes * 60000, "activeMs": minutes * 60000, "breaks": random.choice([0, 0, 1]),
            "completedAt": start + int(minutes * 0.8) * 60000 if done else None, "timeTo750Ms": int(minutes * 0.8) * 60000 if done else None,
            "startedAt": start, "peakWords": n}
for back in range(1, 120):
    if back in (9, 23, 24, 41, 58, 77, 90, 91, 104): continue
    d = today - datetime.timedelta(days=back)
    entries.append(entry(d, page(random.choice([520, 760, 780, 820, 900, 1100, 760, 1350])), random.choice([6, 7, 7, 8, 9, 22])))
entries.append(entry(today, TODAY, 7))
body = json.dumps({"version": 1, "entries": entries, "projects": [book, story], "dayDrafts": []}).encode()
req = urllib.request.Request(base + "/api/import", body, {"Content-Type": "application/json", "X-Wordhoard-Key": key})
print(urllib.request.urlopen(req).read().decode())
