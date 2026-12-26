// Backups and synced journals hold these names, so never rename or remove one.
const list = (names: string) => new Set(names.split(' '))

// Drawn in public/manuscript-icons.svg. The page loads that file the first time
// it shows one of these.
export const laterDrawings = list('alarm-clock ambulance ampersand amphora anchor anvil apple armchair asterism atom axe baby backpack balcony ' +
  'balloon banana bandage banknote barrel baseball basketball bath beach-ball bean bed beer bell biceps-flexed ' +
  'big-wave binoculars biohazard birdhouse bomb bone book-heart boom-box bot bottle-wine bow-arrow ' +
  'bowl-chopsticks bowling boxing-glove brain brick-wall bridge briefcase briefcase-medical broom bug building ' +
  'building-complex bus cable-car cake cake-slice camera candy candy-cane cap car car-taxi-front caravan carrot ' +
  'cassette-tape cctv cheese chef-hat cherry chess-king chess-knight chess-pawn chess-queen chess-rook church ' +
  'cigarette cinema circle-question-mark citrus clef-treble clock cloud cloud-fog cloud-lightning cloud-snow ' +
  'cloud-sun clover cog coins concierge-bell cookie cooking-pot cpu croissant cross crosshair cupcake dices ' +
  'disc-3 dna dog doghouse dome door-closed door-open door-stairwell drafting-compass drama drone droplet drum ' +
  'drumstick duck dumbbell earth eclipse egg eye-closed face-angry face-grinning face-slightly-frowning ' +
  'face-slightly-smiling factory fence ferris-wheel film fingerprint-pattern fish fishing-rod flag flame-kindling ' +
  'flashlight flask-conical flask-round flower flower-2 football-helmet footprints fuel galaxy gamepad-2 gavel ' +
  'gem gift glasses globe goal golf-ball graduation-cap grape guitar guitar-electric hamburger hammer hand ' +
  'hand-coins hand-fist hand-heart hand-metal handbag hands-folded handshake hard-hat hat-glasses heart-crack ' +
  'heart-handshake heart-pulse helicopter hiking-stick hockey-stick hospital hot-air-balloon hotel house-heart ' +
  'houses ice-cream-cone ice-skate infinity jacket joystick kayak lamp lamp-desk landmark languages laptop lasso ' +
  'leather lectern life-buoy lighthouse lock-keyhole-open lollipop luggage magnet mail mailbox map-pin mars ' +
  'martini megaphone message-circle metronome mic-vocal microscope milk mirror-round moon-star mosque motorbike ' +
  'mountain-snow mouth newspaper notebook nut omega orbit origami package paintbrush palette panda parasol park ' +
  'party-popper paw-print pen-tool perfume-bottle person-arms-spread person-cycling person-running ' +
  'person-swimming person-walking person-walking-cane person-wheelchair-mobility persons-holding-hands phone ' +
  'pickaxe piggy-bank pill pizza plane plane-takeoff plant-pot playing-cards pocket-knife popcorn presentation ' +
  'puzzle pyramid quote rabbit radar radiation radio-tower rainbow rat recycle ribbon road robot-arm ' +
  'rocking-chair roller-coaster rose rotate-ccw-clock rugby-ball ruler sailboat satellite satellite-dish scale ' +
  'school scooter scroll shell shield ship-cargo ship-wheel shirt shopping-bag shopping-basket shovel shrimp ' +
  'shrub signature signpost siren snail snowflake sofa soup spade sparkle sparkles speech spool sport-shoe ' +
  'spotlight squirrel stamp stethoscope stone store sun-moon sunrise sunset swords syringe target telescope ' +
  'tennis-ball tent test-tube theater thermometer thermometer-snowflake tic-tac-toe ticket tombstone toolbox ' +
  'tornado toy-brick tractor train-front train-track tram-front transgender tree-deciduous tree-palm trees ' +
  'triangle triangle-exclamation-point trophy truck turtle tv umbrella university user users utensils van vault ' +
  'venetian-mask venus venus-and-mars video virus volcano volleyball wand-sparkles wardrobe watch wheat whistle ' +
  'wine worm wrench zap')

// Drawn in public/icons.svg, with the icons of the app itself.
export const sharedDrawings = list('feather mail-open heart key skull ghost sword crown castle house map compass ship rocket mountain tree-pine ' +
  'sheep bird cat moon flame music hourglass search lock eye scissors scroll-text lightbulb ear sprout leaf waves ' +
  'sun cloud-rain wind star library calendar-days trash-2 book-open book-marked bookmark notebook-pen pencil ' +
  'pen-line keyboard type image coffee piano headphones clapperboard medal chart-column timer award')
