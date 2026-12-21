# Sample journal for screenshots: original prose, never Simon's writing.
import json, urllib.request, uuid, random, datetime, sys, re
port = int(sys.argv[1]); random.seed(11)
words = lambda t: len(re.findall(r"\S+", t))
CH = [
("The Glass Orchard", """The orchard had been glass for as long as anyone in Merrow could remember. In spring the blossom came out clear as frost, and when the wind came down off the hill the whole slope rang like a shelf of wine glasses touched by a careless sleeve.

Ada kept the ledger. She had kept it since she was eleven, when her grandmother's hands began to shake too much for the pen, and she kept it now in the stone hut at the bottom of the rows, where the light came in green through the leaves and the ink never quite dried.

"You're late," she said, without looking up.

Tom set his basket on the bench. "The ladder slipped."

"The ladder always slips."

"Then someone should buy a better ladder." He sat down across from her and began to unpack the morning's picking, one apple at a time, laying each on the felt so it would not chip. Forty of them. Each one held a seed of light at its core, small and steady, like a candle seen through a long window.

Ada counted them twice. She wrote the number down, then the weight, then the colour of the light, which today was the pale gold of *new straw*.

"They're heavier this year," Tom said.

"Are they?"

"You know they are. You wrote it down yesterday, and the day before." He turned one of the apples so it caught the sun. "Do you think it means something?"

She did. She had thought so for a month, ever since the first heavy apple came down from the high rows and pulled at her palm like a stone. But her grandmother had taught her that the ledger was for what happened, not for what it meant, so she had written only numbers and kept the rest to herself.

"I think it means you picked from the wrong trees," she said. Then, more kindly: "Sit. There's tea."

He poured it himself. Outside, the orchard chimed, very softly, the way it did before rain."""),
("The Ledger", """Every orchard in the valley kept a ledger, but only Merrow's went back three hundred years. The first pages were written in a hand so cramped and brown that Ada needed a lens to read them, and the entries were short: a date, a count, a word for the weather. *Hail. Fair. Bells.*

Bells. She had never understood that one. It appeared eleven times in the first century and then never again, as though whatever had rung in the orchard had stopped, or as though the people keeping the book had grown used to it and no longer thought it worth the ink.

On the night after Tom's heavy apples she sat up with the oldest volume open on her knees and read until the candle guttered. She found the eleven bells. She found, beside the last of them, a pressed blossom so thin she could see the page through it. And beneath the blossom, in a different and much younger hand, a single line that someone had tried to scrape away.

**Count the seeds, not the fruit.**"""),
("Hail", """The hail came in the second week of June, out of a sky that had been blue at breakfast. Ada heard it before she saw it: a sound like gravel thrown at a window, and under it a higher sound she had never heard in her life, a long sweet ringing that went on and on.

She ran out into the rows. Ice bounced off her shoulders. All around her the glass trees were singing, every branch and leaf and hanging apple, and not one of them had cracked.

Tom found her there an hour later, soaked to the skin, laughing at nothing.

"Bells," she told him. "It's in the book. It's been in the book the whole time.\""""),
("Seeds", """There were forty-one seeds in the apple she cut open that night, which was forty more than an apple ought to have. They lay on the felt in a little pool of light, each one warm to the touch.

Ada did not write them down. She sat with her hands flat on the table and looked at them for a long time, and then she went to fetch her grandmother."""),
("The Hill Road", ""),
("Winter Pruning", ""),
]
STORY = """Nobody in the village could say when the sheep had begun to slow down. It happened the way a clock runs down, a little each day, so that by the time anyone noticed, the flock on Harrow Hill was moving at the pace of cloud shadows.

The children timed them. One ewe took a whole afternoon to cross the lane. A lamb born in March was still halfway through its first jump in May, legs tucked, ears flying, hanging a hand's width above the grass like a picture of itself.

The vicar said it was a judgement. The doctor said it was the damp. Old Marrin, who had kept sheep on that hill for sixty years, said nothing at all. He only carried his chair out into the field, and sat down among them, and slowed down too."""
TODAY = """Woke before the alarm again, which is either a good sign or a sign I need more sleep. The kettle, the cold kitchen, the radiator ticking as it warms. I like this hour. Nobody needs anything from me yet.

Yesterday's chapter went better than I expected. I'd been dreading the hail scene for a week, and then it more or less wrote itself once I stopped trying to make it *dramatic* and just let Ada stand in the rows and listen. I think that's the whole trick with her. She notices things. If I let her notice, the scene moves.

Things to do today: finish the seed chapter, answer the library about the reading in March, buy a better lamp for the desk, because this one makes everything look like an old photograph.

Also the line in the ledger. *Count the seeds, not the fruit.* I wrote it without knowing what it meant, and now I think the whole back half of the book is hiding inside it. That happens sometimes. You put a door in a wall and only later find out where it goes."""
POOL = [p for p in (TODAY + "\n\n" + CH[0][1] + "\n\n" + STORY).split("\n\n") if words(p) > 25]
def page(n):
    out = []
    while sum(map(words, out)) < n: out.append(random.choice(POOL))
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
req = urllib.request.Request(f"http://127.0.0.1:{port}/api/import", body, {"Content-Type": "application/json"}, method="POST")
print(urllib.request.urlopen(req).read().decode())
