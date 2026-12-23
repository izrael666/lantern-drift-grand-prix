// Lantern Drift Grand Prix — static game data.
// Everything in this module is original content invented for this entry:
// the festival, the racers, the three circuits, the items and the pit-lane
// gossip. No names, art or music are borrowed from any existing game.
//
// The three circuits are described as closed loops of control points in
// world units. world.js turns them into smooth Catmull-Rom centrelines, so
// a track designer only has to nudge these points to reshape a corner.
// Coordinates grow right (x) and down (y), matching canvas space. Each
// circuit is roughly 2400 x 1700 units, which at kart speed gives a lap of
// about forty-five seconds: long enough for a comeback, short enough that
// a three-lap race fits in a coffee break.

export const GAME_TITLE = 'Lantern Drift Grand Prix';
export const GAME_SUBTITLE = 'Eight karts. Three laps. One very smug lantern.';
export const LAPS = 3;
export const FIELD_SIZE = 8;

// ---------------------------------------------------------------- racers
// Four karts are selectable by the player (playable: true); the other four
// only ever appear as rivals. Stats are 0..10 and feed the physics:
//   speed   -> top speed on the straights
//   accel   -> how quickly the kart gets there
//   grip    -> steering authority and off-track forgiveness
//   drift   -> how fast a drift charges its boost
//   weight  -> who wins when two karts lean on each other
// Colours are the kart body, trim and helmet so the field reads at a glance
// even in the minimap dots.

export const RACERS = [
  {
    id: 'ember', name: 'Ember', driver: 'Pippa Vale', number: 7, playable: true,
    body: '#e8452c', trim: '#ffd23f', helmet: '#fff3e0', suit: '#7a1f12',
    stats: { speed: 7, accel: 8, grip: 7, drift: 8, weight: 5 },
    blurb: 'A festival cook who tuned her kart with a soup ladle. Balanced and brave.',
    quote: 'Hold my lantern and watch this corner.',
  },
  {
    id: 'tide', name: 'Tide Runner', driver: 'Marlo Quinn', number: 3, playable: true,
    body: '#1d7fd1', trim: '#bfe9ff', helmet: '#e8fbff', suit: '#0d3a5c',
    stats: { speed: 8, accel: 6, grip: 8, drift: 6, weight: 6 },
    blurb: 'Harbour kid, smooth as harbour water. Corners like the tide: slowly, then all at once.',
    quote: 'The bay always lets me through.',
  },
  {
    id: 'moss', name: 'Mossback', driver: 'Fern Okafor', number: 12, playable: true,
    body: '#3f9e4d', trim: '#e6f7c9', helmet: '#f4ffe3', suit: '#1d4a24',
    stats: { speed: 6, accel: 7, grip: 10, drift: 7, weight: 7 },
    blurb: 'A trail warden whose kart grips like roots. Grass, gravel, soap: Mossback shrugs at all three.',
    quote: 'Slow is smooth. Smooth is first.',
  },
  {
    id: 'comet', name: 'Comet', driver: 'Rhea Solace', number: 21, playable: true,
    body: '#7b3fd4', trim: '#ffb3e2', helmet: '#ffe9f7', suit: '#3c1a6e',
    stats: { speed: 10, accel: 5, grip: 5, drift: 9, weight: 4 },
    blurb: 'An astronomer who only races at dusk. Fastest kart on the grid, if you can keep it pointing forwards.',
    quote: 'Gravity is just a suggestion.',
  },
  {
    id: 'biscuit', name: 'Biscuit', driver: 'Tommo Crumb', number: 5, playable: false,
    body: '#e8a33d', trim: '#fff0d6', helmet: '#fff8ec', suit: '#7a4a12',
    stats: { speed: 6, accel: 9, grip: 6, drift: 6, weight: 8 },
    blurb: 'Baker by dawn, menace by dusk. Launches off the grid like a bun from a toaster.',
    quote: 'Fresh out of the oven, coming through!',
  },
  {
    id: 'velvet', name: 'Velvet', driver: 'Ines Marlowe', number: 9, playable: false,
    body: '#c2185b', trim: '#ffd7e8', helmet: '#fff0f6', suit: '#5c0f30',
    stats: { speed: 8, accel: 7, grip: 7, drift: 8, weight: 5 },
    blurb: 'A theatre usher with perfect posture and no mercy in the final lap.',
    quote: 'Darling, the podium is reserved.',
  },
  {
    id: 'anchor', name: 'Anchor', driver: 'Bram Holt', number: 44, playable: false,
    body: '#455a64', trim: '#cfd8dc', helmet: '#eceff1', suit: '#263238',
    stats: { speed: 7, accel: 5, grip: 6, drift: 5, weight: 10 },
    blurb: 'Retired ferryman. His kart is basically a small boat with opinions. Do not lean on it.',
    quote: 'I do not move. The track moves.',
  },
  {
    id: 'juniper', name: 'Juniper', driver: 'Suki Aren', number: 16, playable: false,
    body: '#00a08a', trim: '#d2fff4', helmet: '#eafffb', suit: '#00544a',
    stats: { speed: 7, accel: 8, grip: 8, drift: 7, weight: 5 },
    blurb: 'Orchard sprinter, youngest on the grid, collects coins like they owe her money.',
    quote: 'Catch me at the lanterns!',
  },
];

// Rival personalities. skill scales AI top speed and cornering bravery,
// aggression decides how often a rival spends an item on you, and wobble is
// how much their racing line wanders. Keyed by racer id.
export const AI_PROFILES = {
  ember:   { skill: 0.965, aggression: 0.55, wobble: 14, itemDelay: [1.2, 3.0] },
  tide:    { skill: 0.975, aggression: 0.40, wobble: 9,  itemDelay: [1.6, 3.6] },
  moss:    { skill: 0.955, aggression: 0.30, wobble: 7,  itemDelay: [2.0, 4.2] },
  comet:   { skill: 0.990, aggression: 0.65, wobble: 18, itemDelay: [1.0, 2.6] },
  biscuit: { skill: 0.950, aggression: 0.70, wobble: 16, itemDelay: [0.9, 2.4] },
  velvet:  { skill: 0.980, aggression: 0.60, wobble: 10, itemDelay: [1.1, 2.8] },
  anchor:  { skill: 0.945, aggression: 0.45, wobble: 6,  itemDelay: [1.8, 4.0] },
  juniper: { skill: 0.970, aggression: 0.50, wobble: 13, itemDelay: [1.3, 3.2] },
};

export const DIFFICULTIES = [
  { id: 'casual', name: 'Casual', aiSpeed: 0.90, rubber: 0.55, blurb: 'A friendly festival run. Rivals lift off when you fall behind.' },
  { id: 'pro',    name: 'Pro',    aiSpeed: 0.985, rubber: 0.8,  blurb: 'The real Grand Prix. Clean lines and honest speed.' },
  { id: 'legend', name: 'Legend', aiSpeed: 1.045, rubber: 1.0,  blurb: 'Lanterns out, elbows out. The field races like it means it.' },
];

// ----------------------------------------------------------------- items
// Items come from the glowing lantern crates scattered on the racing line.
// The further back you are, the stronger the draw — a small mercy that keeps
// every race alive until the final corner. `weight` is [front, mid, back]
// draw weight by race position; `glyph` is drawn in the HUD slot.

export const ITEMS = {
  pepper: {
    id: 'pepper', name: 'Comet Pepper', glyph: '🌶', colour: '#ff5722',
    weight: [3, 6, 9],
    blurb: 'A mouthful of festival fire. Big boost for three seconds.',
  },
  bubble: {
    id: 'bubble', name: 'Bubble Shield', glyph: '🫧', colour: '#4fc3f7',
    weight: [7, 6, 4],
    blurb: 'A soap-bubble dome that pops instead of you. Blocks one hit.',
  },
  ink: {
    id: 'ink', name: 'Ink Splash', glyph: '🦑', colour: '#5e35b1',
    weight: [2, 5, 8],
    blurb: 'Fling squid ink at the kart ahead. They slow down and see spots.',
  },
  magnet: {
    id: 'magnet', name: 'Coin Magnet', glyph: '🧲', colour: '#ef5350',
    weight: [5, 6, 5],
    blurb: 'For eight seconds nearby coins fly to you. Coins mean speed.',
  },
  soap: {
    id: 'soap', name: 'Soap Slick', glyph: '🧼', colour: '#aed581',
    weight: [8, 6, 3],
    blurb: 'Drop a bar of festival soap behind you. Whoever hits it spins.',
  },
  lantern: {
    id: 'lantern', name: 'Guiding Lantern', glyph: '🏮', colour: '#ffb300',
    weight: [0, 2, 7],
    blurb: 'The festival lantern itself tows you: long boost, perfect grip.',
  },
};
export const ITEM_IDS = Object.keys(ITEMS);

// ---------------------------------------------------------------- tracks
// theme drives the painted world: ground gradient, water, sand, foliage,
// kerb pair, asphalt tint, sky wash for menus, and the decorative set
// (lanterns / pines / coral). `width` is the asphalt width in world units;
// wider is kinder. `itemRows` and `coinArcs` are fractions of a lap where
// crates and coin strings sit.

export const TRACKS = [
  {
    id: 'lantern-bay', name: 'Lantern Bay', tagline: 'The festival circuit — harbour sweepers and lantern straights.',
    width: 168, laps: LAPS,
    points: [
      [520, 1380], [430, 980], [560, 620], [920, 430], [1330, 470], [1620, 300],
      [1980, 360], [2140, 700], [1980, 1010], [2050, 1330], [1760, 1560],
      [1330, 1460], [1080, 1620], [760, 1560],
    ],
    theme: {
      groundA: '#7ec850', groundB: '#4e9a3d', patch: '#8fd65f', water: '#2e9fd8',
      waterDeep: '#1b6fa8', sand: '#f2dd9b', foliage: ['#2e7d32', '#43a047', '#66bb6a'],
      trunk: '#6d4c2f', kerbA: '#e53935', kerbB: '#fafafa', asphalt: '#4a4f57',
      asphaltEdge: '#33373d', sky: ['#ffe3a3', '#ff9e7d', '#7e57c2'], decor: 'lantern',
      banner: ['#e8452c', '#ffd23f', '#1d7fd1', '#3f9e4d', '#c2185b'],
    },
    itemRows: [0.10, 0.27, 0.44, 0.60, 0.76, 0.90],
    coinArcs: [0.05, 0.19, 0.35, 0.52, 0.68, 0.84, 0.96],
    notes: ['Grandstand on the start straight', 'Hairpin at the old lighthouse', 'Fastest corner: Festival Sweep'],
  },
  {
    id: 'pinecone-ridge', name: 'Pinecone Ridge', tagline: 'A forest climb with switchbacks and a brave downhill.',
    width: 150, laps: LAPS,
    points: [
      [480, 1460], [380, 1040], [640, 760], [520, 430], [900, 300], [1240, 520],
      [1560, 340], [1960, 420], [2100, 800], [1820, 1040], [1960, 1400],
      [1560, 1580], [1180, 1380], [880, 1600], [620, 1560],
    ],
    theme: {
      groundA: '#5da653', groundB: '#33691e', patch: '#6fbf5e', water: '#4db6c9',
      waterDeep: '#2b7f96', sand: '#e8d8a8', foliage: ['#1b5e20', '#2e7d32', '#558b2f'],
      trunk: '#4e342e', kerbA: '#fb8c00', kerbB: '#fff8e1', asphalt: '#454a4f',
      asphaltEdge: '#2e3236', sky: ['#c8f0ff', '#8fd0ff', '#3d6fb4'], decor: 'pine',
      banner: ['#fb8c00', '#43a047', '#fdd835', '#8d6e63', '#26a69a'],
    },
    itemRows: [0.08, 0.24, 0.41, 0.57, 0.73, 0.88],
    coinArcs: [0.04, 0.16, 0.32, 0.49, 0.65, 0.80, 0.94],
    notes: ['Switchbacks above the treeline', 'Pinecone chicane at halfway', 'Downhill plunge to the finish'],
  },
  {
    id: 'coral-dunes', name: 'Coral Dunes', tagline: 'Sun-baked sand, coral arches and one very long beach straight.',
    width: 178, laps: LAPS,
    points: [
      [560, 1420], [420, 1020], [700, 700], [620, 380], [1080, 320], [1420, 560],
      [1780, 380], [2120, 560], [2020, 960], [2160, 1300], [1820, 1540],
      [1400, 1400], [1120, 1600], [780, 1520],
    ],
    theme: {
      groundA: '#f4d98c', groundB: '#e0b96a', patch: '#fbe7ae', water: '#26c6da',
      waterDeep: '#00838f', sand: '#fff3c4', foliage: ['#26a69a', '#4db6ac', '#80cbc4'],
      trunk: '#8d6e63', kerbA: '#00acc1', kerbB: '#ffffff', asphalt: '#5a5148',
      asphaltEdge: '#403931', sky: ['#fff3c4', '#ffb37d', '#e2607a'], decor: 'coral',
      banner: ['#00acc1', '#ff7043', '#ffd54f', '#26a69a', '#ec407a'],
    },
    itemRows: [0.09, 0.26, 0.43, 0.59, 0.75, 0.91],
    coinArcs: [0.05, 0.18, 0.34, 0.51, 0.67, 0.83, 0.95],
    notes: ['Beach straight along the lagoon', 'Coral arch over turn four', 'Sand traps punish greedy lines'],
  },
];

// ------------------------------------------------------------- flavour
// Rotating pit-lane commentary shown in the ticker during a race, loading
// tips on the title screen, and the festival banners strung over the track.

export const COMMENTARY = [
  'The lanterns are lit and the harbour is holding its breath.',
  'A reminder: soap is for washing, not for winning. Allegedly.',
  'The crowd waves paper lanterns as the field storms past.',
  'Someone in row three is selling comet peppers. Bold.',
  'That drift left sparks the colour of sunset.',
  'The lighthouse keeper has seen this corner go wrong before.',
  'Coins on the racing line — the brave will collect them all.',
  'Biscuit smells faintly of cinnamon and danger.',
  'The festival band is playing faster. So is everyone else.',
  'Anchor has not moved. The track, however, has.',
  'A bubble shield pops somewhere in the midfield!',
  'The final lap bell is polished and ready.',
];

export const TIPS = [
  'Hold SHIFT while steering to drift. Release for a boost — longer drift, bigger boost.',
  'Lantern crates refill every few seconds. The further back you are, the better the item.',
  'Coins make you faster. Ten coins is a real edge on the straights.',
  'Grass and sand slow you down. The kerbs are your friends; the lawn is not.',
  'A Bubble Shield blocks one Ink Splash or Soap Slick. Spend it wisely.',
  'Click the mouse (or press SPACE) to use your item the moment it matters.',
  'Watch the minimap: a rival dot swelling behind you means trouble.',
  'Brake before the hairpin, not during it. Your tyres will thank you.',
];

export const BANNER_WORDS = ['LANTERN', 'DRIFT', 'GRAND', 'PRIX', 'FESTIVAL', 'GO!', 'BAY', 'RIDGE', 'DUNES'];

export const ORDINALS = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th'];

export const CONTROLS_HELP = [
  ['W / ↑', 'Accelerate'],
  ['S / ↓', 'Brake, then reverse'],
  ['A D / ← →', 'Steer'],
  ['SHIFT', 'Drift (release for boost)'],
  ['SPACE / E / Click', 'Use item'],
  ['P / ESC', 'Pause'],
  ['M', 'Mute / unmute'],
  ['Mouse', 'Menus, buttons, item use'],
];
