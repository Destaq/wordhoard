// Invented sentences for checking the reading of tone and feelings. Each line
// holds the tone a careful reader would give it, the feelings in it and the
// sentence. + positive, - negative, ± both, 0 neither.
export type Tone='+'|'-'|'±'|'0'
export interface Labeled {tone: Tone, feelings: string[], text: string}
const labeled=(rows: string): Labeled[]=>rows.trim().split('\n').map(row=>{
  const [tone='',feelings='',text='']=row.split('|').map(s=>s.trim())
  return {tone:tone as Tone,feelings:feelings.split(' ').filter(Boolean).sort(),text}
})

// Labeled before the rules were written.
export const first=labeled(`
  + | joy | I was happy that summer.
  - | | I was not happy that summer.
  - | | She was never happy in that house.
  - | | He didn’t love her, and she knew it.
  - | | Nobody was happy about the new rules.
  0 | | I’m not sad, just quiet.
  0 | | She was not afraid of him.
  0 | | He no longer feared the water.
  - | | They were no longer happy together.
  - | | The dinner was far from perfect.
  - | | Marta was anything but pleased.
  - | | I was too tired to be happy for her.
  - | | He wasn’t exactly thrilled to see us.
  - | | “I don’t trust you,” she said.
  - | | There was no joy in the work anymore.
  - | | She hardly enjoyed the wedding.
  - | | It was barely decent, that hotel.
  - | | We lived without love for eleven years.
  0 | | He walked into the surf without fear.
  - | | Neither of them was happy.
  0 | | She was neither happy nor sad.
  - | | It was not a good year.
  - | | I can’t trust my own memory.
  - | | He couldn’t love a child who looked like his brother.
  0 | | Don’t be sad, little one.
  0 | | Don’t worry about the dishes.
  0 | | “Never fear,” said the captain.
  - | | I don’t think she was ever really happy.
  - | | I have never felt safe in this town.
  - | | The soup isn’t good.
  - | | None of us felt safe after that.
  - | | It did not make me happy.
  - | | He had no friends in the village.
  - | | There’s no hope, the doctor told them.
  - | | She isn’t beautiful or clever, he wrote.
  - | | The old man was seldom kind.
  0 | | There is nothing to fear here.
  - | | Nothing good ever came of it.
  0 | | Nothing was wrong with the car.
  0 | | He did not smile.
  0 | | Nobody laughed.
  0 | | She never cried in front of the children.
  0 | | We did not fight that night.
  0 | | I wasn’t angry, I told him.
  - | sadness | I wasn’t happy, I was miserable.
  + | joy | I wasn’t sad but happy, for once.
  - | anger | He was not sad but furious.
  + | joy love | She was not only happy but loved.
  + | joy | Not only was he happy, he was singing.
  + | joy | I can’t help smiling when I think of it.
  + | joy | She couldn’t help laughing.
  + | joy | I have never been happier.
  + | joy | I couldn’t be happier for you both.
  + | joy | We had never been so happy.
  - | | It couldn’t have been worse.
  - | fear | I had never been so afraid in my life.
  + | | No doubt it was a good idea.
  + | | He was, no doubt, a brave man.
  + | joy | It was not just fun, it was ours.
  + | joy | Why not be happy?
  + | joy | She wasn’t merely pleased.
  0 | | He was not unhappy there.
  0 | | I’m not unhappy, exactly.
  + | love | She never stopped loving him.
  + | love | He couldn’t stop loving her if he tried.
  - | sadness | I couldn’t stop crying.
  - | sadness | He could not hide his disappointment.
  + | joy | She could hardly contain her excitement.
  - | anger | She could barely hide her anger.
  + | love | Nothing but love would have made her stay.
  + | | There was nothing better than a warm bed.
  + | love | I can’t live without your love.
  + | | I can’t thank you enough.
  + | | He was nothing if not honest.
  + | joy | Isn’t it delightful?
  + | | Isn’t she beautiful!
  + | love | Don’t you just love the sea?
  - | | Why aren’t you happy?
  0 | | It was kind of late to call.
  0 | | What kind of man leaves a note like that?
  0 | | I’m kind of hungry.
  + | love | That was kind of you.
  + | love | He was kind to the dog.
  0 | | She was pretty sure the door had been locked.
  0 | | It’s pretty late.
  - | | I was pretty tired by then.
  + | | She wore a pretty dress.
  + | | The garden was pretty, and the gate stood open.
  0 | | You’d better go before it rains.
  0 | | We had better ask the neighbors.
  + | | I feel better this morning.
  0 | | “Good morning,” said the clerk.
  0 | | He left town for good.
  0 | | She knew a great deal about bees.
  + | | It was a great day.
  0 | | In spite of the rain we walked.
  + | | He was mad about jazz and about her.
  - | anger | My father was mad at me all week.
  0 | | “Come here!” she cried.
  0 | | “Wait for me,” cried Tom from the stairs.
  - | sadness | She cried until the kettle boiled.
  - | sadness | I cried all the way home on the bus.
  0 | | I’m afraid we’re closed.
  0 | | “I’m afraid so,” he said.
  - | fear | I’m afraid of the cellar.
  0 | | I was dying to see the letter.
  - | | Her dog died in March.
  0 | | What the hell was that?
  0 | | The road was dead straight for miles.
  0 | | They made fun of his coat.
  + | joy | We had fun at the lake.
  0 | | The patient was asleep.
  + | | He was a patient teacher.
  0 | | She read a horror story on the train.
  0 | | The letter was written by Hope and her sister.
  0 | | Then Grace came in with the coats.
  + | joy | I was terribly happy to hear it.
  + | joy | She smiled at him across the table.
  + | joy love | They laughed and hugged on the platform.
  - | sadness | The funeral left us all in tears.
  - | fear | Her hands trembled as she opened the envelope.
  - | anger | He was furious about the money.
  ± | joy sadness | He was happy and she was miserable.
  ± | joy fear | I am excited and scared at the same time.
  + | | It was a lovely, warm evening.
  - | | The war took both his brothers.
  - | | My head hurt and my throat was worse.
  + | joy | Today was wonderful and I enjoyed every minute.
  - | sadness | I feel lonely tonight.
  + | love | I trust him with my life.
  0 | surprise | She was surprised to find the light on.
  0 | | She was not surprised.
  0 | | He put the bread on the table and sat down.
  0 | | The train was late, and it was raining again.
  - | | The meeting was not a success.
  - | | I wasn’t brave enough to call.
  - | | It isn’t fair, she kept saying.
  - | | He was not a good father.
  - | | She had never known peace.
  - | | No one helped us.
  - | | Help never came.
  - | | There was little hope left.
  - | | He lost all hope that winter.
  - | | I wish I were brave.
  - | | If only I had been happy there.
  - | | We ran out of patience.
  - | | She showed a complete lack of respect.
  - | | The apology was less than sincere.
  0 | | Less afraid now, she opened the second door.
  - | fear | She answered with fear instead of joy.
  - | sadness | He was more sad than angry.
  - | anger | She did not look at him, and she was angry.
  + | joy | He didn’t answer, but his smile said enough.
  + | joy | She did not notice the happy couple behind her.
  - | anger | I never answered his angry letter.
  + | love | I didn’t sleep, and I thought of my friends.
  - | | The house wasn’t warm, clean or safe.
  - | | It was never a happy, loving home.
  + | joy | Though he had no money, he was happy.
  + | joy | If it doesn’t rain, I’ll be happy.
  + | love | I don’t know why I love him.
  0 | | I don’t know if I love him.
  + | love | I love you, don’t I?
  + | joy | She’s happy, isn’t she?
  + | joy | No, I’m happy here.
  0 | | “No problems,” said the mechanic.
  - | | “You are not my friend,” the boy told him.
  0 | | It wasn’t a disaster.
  0 | | That wasn’t a bad lunch.
  0 | | He isn’t dead, only asleep.
  0 | | There was no pain at all.
  0 | | It was not without its dangers, and not without trouble.
  + | | The plan was not without success.
  0 | | She stopped crying and washed her face.
  0 | | Stop worrying about me.
  - | | I stopped loving him in the spring.
  + | love | Not until morning did we feel safe.
  - | | Somehow I do not feel proud of it.
  - | | I’ve never liked him and never trusted him.
  + | | She was not tired, she was strong.
  0 | | Sad? Not at all.
  + | | Oh great, the car works.
  - | | Oh great, another flat tire.
  - | | Lovely weather, he said, wringing out his socks.
  + | joy | She cried with happiness.
  - | sadness | He laughed bitterly and began to sob.
  0 | | I would have been happy to stay, but no one asked.
  - | | The bed was not comfortable, nor was the room clean.
  - | | Lunch was okay, but I don’t feel well and the news is bad.
`)

// Written after the rules, to look for what they miss. Labeled before the
// first run against them.
export const second=labeled(`
  - | | You never once made her happy.
  - | | “Happy?” she said. “I haven’t been happy since the wedding.”
  + | love | He didn’t know she loved him.
  + | love | She didn’t realize how much he loved her.
  - | | I can’t say I enjoyed it.
  - | | He didn’t seem to be a happy child.
  - | | No child in that school was happy.
  0 | | It’s not that I’m sad, I told her.
  + | love | It’s not that I don’t love you.
  - | | I don’t got no friends.
  - | | Ain’t nobody happy about it.
  - | | You don’t love me, do you?
  - | | “Do you love me?” “No.”
  + | | Who could not respect a woman like that?
  0 | | Was he angry? Not really.
  - | | She’s about as kind as a wasp.
  - | sadness | She forced a smile and went on crying.
  + | joy | Everyone but Paul was happy.
  + | joy | Had it not been for the rain, we would be happier still, but we were happy.
  - | | Happiness was not something he understood.
  - | | Trust was the one thing she could not give him.
  - | | Brave he was not.
  - | | There wasn’t a kind word in the whole letter.
  - | | There was no warmth in his voice.
  - | | The room lacked warmth.
  - | | I’m not in a good mood today.
  0 | | There wasn’t a trace of fear in her face.
  - | fear | I can’t shake the fear that he has followed me.
  - | sadness | He didn’t bother to hide his grief.
  - | anger | She made no effort to hide her contempt.
  - | fear | Nobody understood how frightened she was.
  + | joy | You have no idea how happy I am.
  + | joy | I had forgotten how much I enjoyed the sea.
  + | | Nobody does it better.
  + | | There is no better place to write.
  - | | He was no better than his father.
  - | | Things never got better after that.
  + | | It doesn’t get any better than this.
  + | love | I never loved anyone more.
  + | love | I have never loved anyone as I love you.
  - | | The apology didn’t sound sincere to me.
  - | | She could not bring herself to forgive him.
  - | | I’ll never forgive you for this.
  - | | He refused to help, and the door closed.
  - | | The plan failed to win support.
  - | | She gave up hope in the second winter.
  + | | She never gave up hope.
  + | | We never lost hope.
  - | | The hope went out of her face.
  0 | | The smile faded from his lips.
  - | | She had nothing nice to say about the cake.
  0 | | It’s nothing to worry about.
  0 | | There was no need to worry.
  0 | | No need to be afraid.
  0 | | I’m hardly an enemy, am I?
  - | | Hardly a good start to the year.
  - | | It’s too late to be friends.
  + | joy love | She was too happy to sleep, and too much in love.
  0 | | I wasn’t going to cry.
  0 | | She refused to cry.
  0 | | He wasn’t in pain anymore.
  0 | | The fear was gone.
  0 | | Without a doubt, he had seen us.
  + | | Without a doubt the best meal of the trip.
  - | sadness | I can’t remember ever being so sad.
  - | | I can’t remember the last time I was happy.
  - | | When was I last happy?
  - | | I miss being happy.
  - | | I used to be happy.
  - | | He pretended to be happy.
  - | | I want to be happy, but I don’t know how.
  - | | I would be lying if I said I was happy.
  + | joy | I’d be lying if I said I wasn’t happy.
  - | | Without his help we fell behind.
  + | | With no help from anyone, he had won.
  + | love | “Not to worry, darling,” said my aunt.
  0 | | Not a cloud, not a worry in the world.
  0 | | It was not bad, not bad at all.
  + | | Not bad! Good, even.
  0 | | The color was a rich, warm brown.
  0 | | He put the rag in the bright red bucket.
  0 | | The fair came to town in August.
  0 | | “Well, hell,” said Ruth.
  0 | | That dress is killing me, she joked.
  0 | | They fought their way through the crowd to the exit.
  0 | | He lost his hat on the ferry.
  0 | | The old war stories bored us.
  0 | | “Thanks,” he said, and hung up.
  0 | | The battery was dead.
  0 | | They broke for lunch at the wrong table.
  0 | | Joy poured the tea.
  0 | | Mrs. Darling locked the shop.
  0 | | We walked up Victory Street to the bank.
  + | joy | Joy filled the whole house.
  - | anger | “I hate you!” Anna shouted, not for the first time.
  - | fear | The thought of the dark, not the dark itself, scared him.
  + | joy | Not a day goes by that I don’t smile about it.
  - | | If you were a good son, you would call.
  0 | | I hope not.
  + | joy | Never in my life had I laughed like that.
  + | joy | She smiled, not at me, but she smiled.
  - | sadness | He wasn’t a man who cried, and yet he cried.
  ± | joy sadness | She was sad, not happy, when he left, and happy when he came home.
  - | | The bread was stale and no one enjoyed it.
  + | love | My friend, who never eats meat, had the fish.
  - | fear | The boy who was not afraid of dogs was afraid of the sea.
  - | | It did not feel like a victory, more like a mistake.
`)

// From a second reader. The reading had 115 of these right before it was
// changed for their sake.
export const third=labeled(`
  + | joy | I don’t remember a happier summer.
  - | | It wasn’t the happy ending she’d been promised.
  + | joy | He had never seen her so happy.
  + | joy | I’ve never seen anyone smile like that.
  - | | I didn’t feel happy about it, not really.
  - | | “I’m not happy,” she said, “and I never was.”
  + | love | I love you. I don’t care who knows it.
  + | love | I don’t care, I love him.
  - | | I no longer trust my brother.
  - | | He’s not a kind man.
  - | | My mother wasn’t a warm woman.
  + | joy love | The children laughed and kissed her hands.
  - | sadness | She wasn’t laughing. She was crying.
  0 | | He wasn’t angry with her.
  0 | | You shouldn’t worry so much.
  - | | No good will come of this.
  - | sadness | There was nothing but grief in that house.
  - | | It is not safe here.
  - | | The streets weren’t safe after dark.
  + | | If nothing else, the bread was good.
  + | joy | She couldn’t stop smiling.
  + | joy | He couldn’t help but laugh.
  + | joy | No one laughed louder than my father.
  - | fear | Not even the dog was as scared as I was.
  - | | I have never been good at goodbyes.
  - | | He didn’t win.
  - | | We didn’t win the match.
  - | | She didn’t think he was funny.
  - | | He did not find it funny.
  - | anger | I hate that I can’t tell him.
  - | anger | Not once did he hide that he hated me.
  + | | It wasn’t easy, but we won.
  + | | It wasn’t easy but it was worth it.
  - | | It wasn’t worth it.
  - | | It just wasn’t worth the trouble.
  0 | | It was no trouble at all.
  0 | | “No trouble,” he said.
  - | | I can’t be strong all the time.
  - | | She’d never had a real friend.
  + | love | You’re my best friend.
  - | | Without hope, we kept walking.
  - | fear | I was scared, and nobody helped.
  - | sadness | Nothing could console him, and he wept.
  - | sadness | I didn’t know she was so lonely.
  - | sadness | He never told me he was sad.
  - | sadness | I never knew how sad he was.
  + | love | I never told her I loved her.
  + | love | I never said I loved you enough times.
  - | sadness | Don’t you ever get lonely?
  - | fear | Aren’t you afraid?
  0 | | “Aren’t you afraid?” “No.”
  + | joy | Are you happy?
  - | | He had not been kind to her, and she had not forgotten.
  - | | They hadn’t been happy for years.
  - | | I haven’t been this tired in years.
  + | | I haven’t slept this well in years, and the sea is beautiful.
  - | sadness | I had not cried like that since I was a child.
  - | | She didn’t want his help.
  0 | | I don’t want to fight.
  0 | | I didn’t mean to hurt you.
  0 | | He wouldn’t hurt a fly.
  - | | He didn’t even say thanks.
  + | | The soup was not only hot but delicious.
  - | | The coffee was neither hot nor good.
  - | | Nothing felt good anymore.
  - | | Nothing about the evening was beautiful.
  - | | I was never one of the pretty girls.
  - | | There was no good reason for it.
  0 | | For no good reason he sat down.
  + | joy | She was glad he hadn’t come.
  + | joy | I’m so glad you’re not dead.
  - | fear | He was afraid she wouldn’t come.
  + | | He hoped she wouldn’t come.
  + | joy | It never fails to make me smile.
  + | | It never ceased to be a beautiful city.
  - | | There was no comfort in the words.
  + | joy | I don’t think I’ve ever been happier.
  + | joy | I’m not sure I have ever been so happy.
  - | | It doesn’t matter, he died anyway.
  - | | No, he died in the spring.
  - | | No. He was killed.
  + | joy | “No!” she laughed.
  - | sadness | “No,” she sobbed.
  - | fear | He screamed, but no one came.
  - | | He wasn’t there when his mother died.
  - | | She didn’t come home the night her father died.
  - | | I didn’t speak because my throat hurt.
  - | sadness | I couldn’t speak, I was crying so hard.
  - | | They didn’t notice the blood on the floor.
  - | | I hadn’t seen the blood.
  0 | | There was no blood.
  - | | He did not look at the dead man.
  - | | She couldn’t forget the war.
  - | | He never talked about the war.
  - | | We don’t talk about the murder.
  - | anger | He couldn’t understand her anger.
  - | sadness | I couldn’t bear her sadness.
  - | | I cannot stand the pain.
  - | | The pain would not stop.
  - | | The pain never went away.
  + | love | He never forgot her kindness.
  + | joy | I will never forget her laughter.
  + | joy | She would not trade that joy for anything.
  + | love | Love is not something you can buy.
  + | love | Love does not ask for much.
  + | joy | He didn’t see her smile.
  + | | Beauty isn’t everything.
  + | joy | Her smile didn’t last.
  - | | The peace did not last.
  - | | My friend did not come.
  - | fear | Fear doesn’t ask permission.
  - | | Death does not wait.
  - | sadness | Her tears wouldn’t stop.
  - | | The wound had not healed.
  + | joy | We were happy, weren’t we?
  - | anger | Why wouldn’t I be angry?
  + | joy | And why shouldn’t I be happy?
  + | joy | How could I not be happy?
  + | love | How could you not love him?
  - | sadness | What’s not to regret?
  - | | It was nothing like the good old days.
  - | | He was unable to trust anyone.
  + | love | She never doubted his love.
  - | | She doubted his love.
  + | | I have no doubt he will succeed.
  - | | I doubt he is honest.
  - | fear | “Don’t,” she screamed.
  - | fear | I don’t know what scares me more.
  + | joy | *Happy*, she wrote, and underlined it twice.
  - | | I was **not** happy.
  - | | I was *not happy* there.
  - | | I wasn't happy with the apartment.
  - | | I was NOT happy.
  - | | Not happy. Not at all.
  - | | I am not—and never was—happy.
  - | | I was not, in any way, happy.
  - | | He was not, as it happens, a good driver.
  - | | I am not very happy at all with how this turned out.
  - | | I do not feel like I am a good mother.
  - | | Nobody I knew had ever been that lucky.
  - | | It’s hard to be happy here.
`)

// Labeled after those changes and before their first run, with 38 right.
export const fourth=labeled(`
  - | sadness | Dad called and I cried the whole time, like an idiot.
  + | joy | We ate oranges on the pier and laughed at the gulls.
  - | | I didn’t win the contest and I’m too tired to write about it.
  - | | Work was awful again.
  + | | It’s good to be home, even if the boiler doesn’t work.
  - | fear | I keep worrying that the letter never arrived.
  0 | | The clerk didn’t smile or look up.
  - | | He had never been much of a friend to her.
  + | joy | She couldn’t remember when she had last laughed so hard.
  - | anger | “You never listen,” she said, furious now.
  + | love | He kissed her before she could say no.
  - | | There wasn’t any peace in that house until the old man left.
  0 | | No one mourned him.
  - | | He’d been a soldier, and he was not proud of it.
  + | | She wasn’t a great cook, but the soup was good.
  - | fear | Something moved in the dark and she screamed.
  + | joy | I didn’t expect to enjoy it, but I enjoyed it.
  0 | | Don’t you dare cry, said Ruth.
  - | | I don’t have the strength for another winter.
  + | love | If there was one thing he loved, it was the river.
  - | | The captain trusted nobody.
  - | | He loved no one.
  - | | He smiled at nobody and trusted no one.
  - | | I have lost my courage.
  + | | The bread was fresh and the coffee wasn’t bad either.
  - | sadness | Not a day passed without regret.
  + | joy | Nobody was happier than me when the snow melted.
  - | | She wanted to be brave, but she wasn’t.
  + | joy | He was glad of the rain, which kept the others away.
  - | | It had been a mistake to come.
  0 | | It had not been a mistake to come.
  - | anger | My sister hates me and I don’t know why.
  0 | | I don’t think she hates me.
  - | fear | I was afraid, not of him, but of what he knew.
  + | joy | For once I wasn’t worried, and I slept, and I woke up happy.
  - | sadness | He stood at the grave and wept without shame.
  - | | “Is it good?” “It’s not good, Papa.”
  + | joy love | My darling, I have never been so happy as I was with you.
  - | | They weren’t cruel people, only weak.
  - | | No amount of money made the work safe.
  0 | | The well was dry and the well-kept lawn was brown.
  + | | It was, without doubt, the best pie in the county.
  - | | It rained all day and I got nothing good done.
  + | love | “I do love you,” he said, “even when I don’t show it.”
  - | | The neighbors never once offered to help.
  - | | She had been pretty once, before the illness.
  + | | I can’t wait to see the beautiful old theater again.
  0 | | He wasn’t the enemy, she reminded herself.
  - | | We buried the dog today and I don’t want to talk to anyone.
  + | joy | At last, no more worries, no more fear, just the sea and a fool grinning at it.
`)
