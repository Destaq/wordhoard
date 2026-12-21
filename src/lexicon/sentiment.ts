// English word forms for a rough reading of the language on the page.
// Surprise can go either way, so it contributes no automatic valence.
const words = (text: string) => new Set(text.trim().split(/\s+/))

export const feelings = {
  joy: words(`
    joy joys joyful joyfully joyous happy happier happiest happily happiness cheerful
    cheerfully cheered cheering delight delights delighted delightful delightfully
    glad gladly gladness pleasure pleased bliss blissful blissfully elated elation
    ecstatic ecstasy excited excitement thrilled thrill jubilant merry merrily
    laugh laughs laughed laughing laughter giggle giggled giggling grin grinned
    grinning smile smiles smiled smiling amused amusement fun celebrate celebrated
    celebration rejoice rejoiced rejoicing enjoy enjoyed enjoying enjoyment
  `),
  sadness: words(`
    sad sadder saddest sadly sadness saddened unhappy unhappiness miserable misery
    sorrow sorrows sorrowful grief grieving grieve grieved mourn mourning mourned
    mournful despair despairing gloomy gloom melancholy depressed depression hopeless
    hopelessness lonely loneliness forlorn heartbroken heartbreak disappointed
    disappointment regret regretted regretful devastated inconsolable weep wept
    weeping cry cried crying sob sobbed sobbing tears tearful sigh sighed
  `),
  anger: words(`
    anger angry angrier angrily enraged rage raging raged furious furiously fury
    wrath wrathful mad hatred hate hated hates hating loathe loathed loathing
    resent resented resentful resentment bitter bitterness annoyed annoyance
    irritated irritation frustrated frustration outraged outrage livid indignant
    indignation disgust disgusted contempt hostility hostile spite spiteful
    scowl scowled scowling snarl snarled fuming seething
  `),
  fear: words(`
    fear fears feared fearful fearing afraid scared scare scares scary frightened
    frightening fright terrified terrifying terror horror horrified
    dread dreaded dreading panic panicked panicking nervous nervously
    anxious anxiously anxiety worry worries worried worrying uneasy unease alarmed
    petrified timid phobia nightmare nightmares tremble trembled trembling
    shudder shuddered shivering shriek shrieked scream screamed screaming
  `),
  surprise: words(`
    surprise surprises surprised surprising surprisingly astonished astonishment
    astonishing amazed amazing amazement shocked shock shocking stunned speechless
    unexpected unexpectedly unbelievable incredulous disbelief bewildered bewilderment
    startled baffled puzzled wonderment awe awestruck gasped flinched
  `),
  love: words(`
    love loves loved loving lovingly beloved adore adores adored adoring devotion
    devoted affection affectionate fond fondness tender tenderness darling sweetheart
    cherish cherished kiss kissed kissing hug hugged hugging embrace embraced
    trust trusts trusted trusting trustworthy faith faithful loyal loyalty rely
    reliable friendship friend friends kindness kind caring cared compassion
    compassionate forgive forgave forgiven comfort comforted comforting safe secure
  `)
}

export const positive = new Set([
  ...feelings.joy, ...feelings.love,
  ...words(`
    good better best great wonderful excellent lovely beautiful beauty
    gorgeous pretty handsome charming elegant graceful perfect brilliant splendid
    magnificent glorious fantastic incredible marvelous marvellous grand superb
    pleasant nice sweet delicious gentle gently warm warmth
    bright brightly sunshine sunny radiant glowing peaceful peace calm calmly
    restful relaxed relax relieved relief ease contentment satisfied
    grateful gratitude thanks thank thankful blessed blessing lucky fortunate
    fortune welcome welcomed generous generosity gracious grace honest honesty
    sincere decent fair wise wisdom clever smart patient patience thoughtful
    polite helpful help helped support supported encourage encouraged encouragement
    praise praised admired admiration respect respected proud pride
    brave bravely courage courageous bold confident confidence strong stronger
    strength capable healthy health alive lively energetic free freedom independent
    hope hopes hoped hopeful hopefully optimistic optimism promise promised
    promising inspired inspiration creative eager eagerly
    enthusiasm enthusiastic adventurous adventure playful funny hilarious
    success successful succeed succeeded win wins won winning victory victorious
    triumph reward worth worthy valuable precious special favorite favourite
    gift abundance plenty rich wealth flourishing flourish
    fresh clean pure innocent innocence harmony united
    reunited reunion forgiving healed healing rescued rescue saved
    protect protected safety shelter paradise heaven heavenly
    enchanting enchanted magical treasure
  `)
])

export const negative = new Set([
  ...feelings.sadness, ...feelings.anger, ...feelings.fear,
  ...words(`
    bad worse worst awful terrible terribly dreadful horrible horrid nasty
    disgusting ugly cruel cruelty evil wicked vile vicious brutal violent violence
    harsh harshly rude selfish greedy greed jealous jealousy shame ashamed guilt
    guilty foolish stupid useless worthless weak helpless powerless exhausted
    exhaustion tired sick sickness ill illness disease dying death dead die died
    kill killed killing murder murdered blood bloody wound wounded pain pains
    painful painfully ache aching hurt hurting harm harmed suffer suffered suffering
    agony anguish distress torture tortured broken shattered destroyed destruction
    ruin ruined damage damaged failure fail failed failing mistake mistakes
    wrong loss lost lose losing abandoned betrayed betrayal lied
    deceit dishonest mistrust suspicious doubt doubts confused confusion trouble
    problems difficult difficulty impossible dangerous danger unsafe threat
    threatened threatening attack attacked fight fighting fought war enemy
    enemies battle defeat defeated conflict argument quarrel shouted yelled
    insult insulted cursed curse punishment punished trapped prison prisoner
    darkness bleak haunted haunting monster demon hell doom doomed
    disaster tragedy tragic
  `)
])
