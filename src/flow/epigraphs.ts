// Short quotations for the writing warm-up. All are old enough to be
// out of copyright: docs/epigraphs.md says where each was found, who translated
// it and why it's free. Add new ones there too. tests/epigraphs.test.ts compares the two.
export interface Epigraph { text: string, author: string, work: string }

export const EPIGRAPHS: Epigraph[] = [
  {
    text: 'If you add only a little to a little and do this often, soon that little will become great.',
    author: 'Hesiod', work: 'Works and Days',
  },
  {
    text: 'As the sweet-apple blushes on the end of the bough, the very end of the bough, which the gatherers overlooked, nay overlooked not but could not reach.',
    author: 'Sappho', work: 'a fragment',
  },
  {
    text: 'Clay is fashioned into vessels; but it is on their empty hollowness, that their use depends.',
    author: 'Laozi', work: 'Tao Te Ching',
  },
  {
    text: 'Dreary Things. … A coachman who is hated by his ox. … A letter from one’s country home with no news in it.',
    author: 'Sei Shōnagon', work: 'The Pillow Book',
  },
  {
    text: 'I and my white Pangur / Have each his special art: / His mind is set on hunting mice, / Mine is upon my special craft.',
    author: 'An Irish monk', work: 'The Monk and His Pet Cat',
  },
  {
    text: 'My hand is weary with writing, / My sharp quill is not steady, / My slender-beaked pen juts forth / A black draught of shining dark-blue ink.',
    author: 'An Irish poet', work: 'Colum Cille the Scribe',
  },
  {
    text: 'Ther nis no werkman, what-so-ever he be, / That may bothe werke wel and hastily.',
    author: 'Geoffrey Chaucer', work: 'The Merchant’s Tale',
  },
  {
    text: 'Many runes the cold has told me, / Many lays the rain has brought me, / Other songs the winds have sung me.',
    author: 'Finnish folk poetry', work: 'The Kalevala',
  },
  {
    text: 'I’ve grown a goitre by dwelling in this den— … My beard turns up to heaven; my nape falls in, / Fixed on my spine.',
    author: 'Michelangelo', work: 'On the Painting of the Sistine Chapel',
  },
  {
    text: 'When I play with my cat who knows whether I do not make her more sport than she makes me?',
    author: 'Michel de Montaigne', work: 'Apology for Raimond Sebond',
  },
  {
    text: 'I have, as it were, to steal the time, and that with difficulty, because my writing hinders me from spinning. I am living in a house that is poor, and have many things to do.',
    author: 'Teresa of Ávila', work: 'The Life of Teresa of Jesus',
  },
  {
    text: 'And now in age I bud again, / After so many deaths I live and write; / I once more smell the dew and rain, / And relish versing.',
    author: 'George Herbert', work: 'The Flower',
  },
  {
    text: 'The Crow crieth. The Lamb blaiteth. The Grasshopper chirpeth. The Whooppoo saith. The Infant crieth. The Wind bloweth. The Goose gagleth.',
    author: 'John Amos Comenius', work: 'Orbis Pictus',
  },
  {
    text: 'All letters, methinks, should be free and easy as one’s discourse; not studied as an oration, nor made up of hard words like a charm.',
    author: 'Dorothy Osborne', work: 'letter to Sir William Temple',
  },
  {
    text: 'I wash’d thy face, but more defects I saw, / And rubbing off a spot, still made a flaw.',
    author: 'Anne Bradstreet', work: 'The Author to Her Book',
  },
  {
    text: 'Rather than not be Mistress of a World, since Fortune and the Fates would give me none, I have made One of my own.',
    author: 'Margaret Cavendish', work: 'The Blazing-World',
  },
  {
    text: 'The last thing we decide on in writing a book is what shall be the first we put in it.',
    author: 'Blaise Pascal', work: 'Thoughts',
  },
  {
    text: 'I begin with writing the first sentence—and trusting to Almighty God for the second.',
    author: 'Laurence Sterne', work: 'Tristram Shandy',
  },
  {
    text: 'To Nobody, then, will I write my Journal! since to Nobody can I be wholly unreserved—to Nobody can I reveal every thought, every wish of my heart.',
    author: 'Fanny Burney', work: 'The Early Diary',
  },
  {
    text: 'My musical friend, at whose house I am now visiting, has tried all the owls that are his near neighbours with a pitch-pipe, set at concert-pitch, and finds they all hoot in B flat.',
    author: 'Gilbert White', work: 'The Natural History of Selborne',
  },
  {
    text: 'I had a great curiosity to talk to the books, as I thought they did … I have often taken up a book, and have talked to it, and then put my ears to it, when alone, in hopes it would answer me.',
    author: 'Olaudah Equiano', work: 'The Interesting Narrative',
  },
  {
    text: 'William tired himself with seeking an epithet for the cuckoo. I sate a while upon my last summer seat, the mossy stone.',
    author: 'Dorothy Wordsworth', work: 'Grasmere journal',
  },
  {
    text: 'What dreadful hot weather we have! It keeps one in a continual state of inelegance.',
    author: 'Jane Austen', work: 'letter to her sister Cassandra',
  },
  {
    text: 'You deserve a longer letter than this; but it is my unhappy fate seldom to treat people so well as they deserve.',
    author: 'Jane Austen', work: 'letter to her sister Cassandra',
  },
  {
    text: 'Whenever I find myself growing vapourish, I rouse myself, wash, and put on a clean shirt, brush my hair and clothes, tie my shoestrings neatly, and in fact adonise as I were going out. Then, all clean and comfortable, I sit down to write.',
    author: 'John Keats', work: 'letter to George and Georgiana Keats',
  },
  {
    text: 'If a Sparrow come before my Window, I take part in its existence and pick about the gravel.',
    author: 'John Keats', work: 'letter to Benjamin Bailey',
  },
  {
    text: 'Nothing puzzles me more than time and space, and yet nothing puzzles me less, for I never think about them.',
    author: 'Charles Lamb', work: 'letter to Thomas Manning',
  },
  {
    text: 'Have you thought of a story? I was asked each morning, and each morning I was forced to reply with a mortifying negative.',
    author: 'Mary Shelley', work: 'introduction to Frankenstein',
  },
  {
    text: 'The sound of water escaping from mill-dams, etc., willows, old rotten planks, slimy posts, and brickwork, I love such things.',
    author: 'John Constable', work: 'letter to John Fisher',
  },
  {
    text: 'If there be a man plagued with the accursed ambition of putting a whole volume into a page, a whole page into a sentence, and that sentence into a word, it is I.',
    author: 'Joseph Joubert', work: 'Thoughts',
  },
  {
    text: 'In composing, as a general rule, run your pen through every other word you have written; you have no idea what vigour it will give your style.',
    author: 'Sydney Smith', work: 'in Lady Holland’s Memoir',
  },
  {
    text: 'Never mind. Up the hill again! Walk we must.',
    author: 'Mary Russell Mitford', work: 'Our Village',
  },
  {
    text: 'What is the price of a day’s labor in Lapland, where the sun never sets for six months?',
    author: 'Nathaniel Hawthorne', work: 'American Note-Books',
  },
  {
    text: 'Something real, cool, and solid lies before you; something unromantic as Monday morning.',
    author: 'Charlotte Brontë', work: 'Shirley',
  },
  {
    text: 'Reason always means what someone else has got to say.',
    author: 'Elizabeth Gaskell', work: 'Cranford',
  },
  {
    text: 'God keep me from ever completing anything. This whole book is but a draught—nay, but the draught of a draught. Oh, Time, Strength, Cash, and Patience!',
    author: 'Herman Melville', work: 'Moby-Dick',
  },
  {
    text: 'For many years I was self-appointed inspector of snow storms and rain storms, and did my duty faithfully.',
    author: 'Henry David Thoreau', work: 'Walden',
  },
  {
    text: 'Of writing many books there is no end; / And I who have written much in prose and verse / For others’ uses, will write now for mine.',
    author: 'Elizabeth Barrett Browning', work: 'Aurora Leigh',
  },
  {
    text: 'Human speech is like a cracked tin kettle, on which we hammer out tunes to make bears dance when we long to move the stars.',
    author: 'Gustave Flaubert', work: 'Madame Bovary',
  },
  {
    text: 'My copy-book was the board fence, brick wall, and pavement; my pen and ink was a lump of chalk.',
    author: 'Frederick Douglass', work: 'Narrative of the Life of Frederick Douglass',
  },
  {
    text: 'Since I began this note I have been called off at least a dozen times; once for the fish-man, to buy a codfish … and now I am at it again, for nothing but deadly determination enables me ever to write; it is rowing against wind and tide.',
    author: 'Harriet Beecher Stowe', work: 'letter to her sister-in-law',
  },
  {
    text: 'It saves time to scribble in a vile hand whole pages as quickly as I possibly can … Sentences thus scribbled down are often better ones than I could have written deliberately.',
    author: 'Charles Darwin', work: 'Autobiography',
  },
  {
    text: 'A small daily task, if it be really daily, will beat the labours of a spasmodic Hercules.',
    author: 'Anthony Trollope', work: 'An Autobiography',
  },
  {
    text: 'I was once told that the surest aid to the writing of a book was a piece of cobbler’s wax on my chair. I certainly believe in the cobbler’s wax much more than the inspiration.',
    author: 'Anthony Trollope', work: 'An Autobiography',
  },
  {
    text: 'The pedigree of honey / Does not concern the bee; / A clover, any time, to him / Is aristocracy.',
    author: 'Emily Dickinson', work: 'Poems',
  },
  {
    text: 'I am just learning to notice the different colors of the stars, and already begin to have a new enjoyment.',
    author: 'Maria Mitchell', work: 'diary',
  },
  {
    text: 'I was born in the town of Kingston, in the island of Jamaica, some time in the present century. As a female, and a widow, I may be well excused giving the precise date of this important event.',
    author: 'Mary Seacole', work: 'Wonderful Adventures of Mrs. Seacole in Many Lands',
  },
  {
    text: 'Began the second part of ‘Little Women.’ I can do a chapter a day, and in a month I mean to be done.',
    author: 'Louisa May Alcott', work: 'journal',
  },
  {
    text: '‘The horror of that moment,’ the King went on, ‘I shall never, never forget!’ ‘You will, though,’ the Queen said, ‘if you don’t make a memorandum of it.’',
    author: 'Lewis Carroll', work: 'Through the Looking-Glass',
  },
  {
    text: 'When fishes set umbrellas up / If the rain-drops run, / Lizards will want their parasols / To shade them from the sun.',
    author: 'Christina Rossetti', work: 'Sing-Song',
  },
  {
    text: 'If you wish to inflict a heartless and malignant punishment upon a young person, pledge him to keep a journal a year.',
    author: 'Mark Twain', work: 'The Innocents Abroad',
  },
  {
    text: 'Think of and look at your work as though it were done by your enemy. If you look at it to admire it you are lost.',
    author: 'Samuel Butler', work: 'Note-Books',
  },
  {
    text: '’Tain’t worth while to wear a day all out before it comes.',
    author: 'Sarah Orne Jewett', work: 'The Country of the Pointed Firs',
  },
  {
    text: 'Should one sit down to paint the scenes among which he has grown, he will find that the facts creep in upon him.',
    author: 'Olive Schreiner', work: 'The Story of an African Farm',
  },
  {
    text: 'It is at these times you realise the blessing of a good thick skirt.',
    author: 'Mary Kingsley', work: 'Travels in West Africa',
  },
  {
    text: 'There is always in February some one day, at least, when one smells the yet distant, but surely coming, summer.',
    author: 'Gertrude Jekyll', work: 'Wood and Garden',
  },
  {
    text: 'To compose was as natural to me as to breathe.',
    author: 'Queen Liliʻuokalani', work: 'Hawaii’s Story by Hawaii’s Queen',
  },
  {
    text: 'The place to observe nature is where you are; the walk to take to-day is the walk you took yesterday.',
    author: 'John Burroughs', work: 'Signs and Seasons',
  },
  {
    text: 'It is one of us that tells this story—but I shall not tell you which: only at the very end perhaps I will.',
    author: 'E. Nesbit', work: 'The Story of the Treasure Seekers',
  },
  {
    text: 'A line will take us hours maybe, / Yet if it does not seem a moment’s thought / Our stitching and unstitching has been naught.',
    author: 'W. B. Yeats', work: 'Adam’s Curse',
  },
  {
    text: 'It is said that the effect of eating too much lettuce is ‘soporific.’ I have never felt sleepy after eating lettuces; but then I am not a rabbit.',
    author: 'Beatrix Potter', work: 'The Tale of the Flopsy Bunnies',
  },
  {
    text: 'Lying in bed would be an altogether perfect and supreme experience if only one had a coloured pencil long enough to draw on the ceiling.',
    author: 'G. K. Chesterton', work: 'On Lying in Bed',
  },
  {
    text: 'Will you choose / Sometimes— / As the winds use / A crack in a wall / Or a drain, / Their joy or their pain / To whistle through— / Choose me, / You English words?',
    author: 'Edward Thomas', work: 'Words',
  },
  {
    text: 'I do like a road, because you can be always wondering what is at the end of it.',
    author: 'L. M. Montgomery', work: 'The Story Girl',
  },
  {
    text: 'Looking back, I imagine I was always writing. Twaddle it was, too. But better far write twaddle or anything, anything, than nothing at all.',
    author: 'Katherine Mansfield', work: 'Journal',
  },
  {
    text: 'No one perhaps has ever felt passionately towards a lead pencil.',
    author: 'Virginia Woolf', work: 'Street Haunting',
  },
  {
    text: 'Stray birds of summer come to my window to sing and fly away.',
    author: 'Rabindranath Tagore', work: 'Stray Birds',
  },
]
