// Lantern Drift Grand Prix — race logic, physics, AI and items.
// (Rendering, menus and input live in the second half of this module.)
//
// The shape of a race:
//   title -> kart select -> track select -> countdown -> race -> results
// Eight karts, three laps, lantern crates for items, coins for speed.
// Progress is measured in centreline samples unwrapped over laps, which
// makes live positions, lap counting and the finish order exact even when
// karts are side by side or one has spun into the flowers.

import { RACERS, AI_PROFILES, DIFFICULTIES, ITEMS, ITEM_IDS, TRACKS, COMMENTARY, TIPS, ORDINALS, CONTROLS_HELP, GAME_TITLE, GAME_SUBTITLE, LAPS, FIELD_SIZE } from './data.js';
import { buildTrack, paintWorld, pointAt, nearestOnTrack, roundRect, makeRng, SAMPLES } from './world.js';
import { SoundBank } from './audio.js';

const VIEW_W = 1280;
const VIEW_H = 720;
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
canvas.width = VIEW_W;
canvas.height = VIEW_H;
const statusEl = document.getElementById('status');

const params = new URLSearchParams(location.search);
const SHOT = params.get('shot');
const SEED = Math.abs(parseInt(params.get('seed') || '7', 10)) || 7;
const TEST_MODE = params.get('test') === '1';

const sound = new SoundBank();
const rng = makeRng(SEED * 1000003 + 17);

// ------------------------------------------------------------------ state
const G = {
  screen: 'title',          // title | howto | karts | tracks | countdown | race | paused | finish
  prevScreen: 'title',
  trackIndex: 0,
  kartIndex: 0,             // index into playable racers
  difficulty: DIFFICULTIES[1],
  track: null,
  worldCanvas: null,
  karts: [],
  player: null,
  crates: [],
  coins: [],
  slicks: [],
  particles: [],
  skids: [],
  floaters: [],             // rising text popups ("+COIN", "BOOST!")
  camera: { x: 0, y: 0, zoom: 0.9 },
  time: 0,                  // global animation clock
  raceTime: 0,
  countdown: 0,
  countdownShown: 4,
  banner: null,             // { text, sub, until }
  toast: null,              // { text, until }
  commentary: '',
  commentaryUntil: 0,
  commentaryIndex: 0,
  results: [],
  finishedAt: 0,
  buttons: [],
  mouse: { x: -100, y: -100, down: false },
  keys: new Set(),
  muted: false,
  shotFrozen: false,
  autopilot: false,
  stats: { itemsUsed: 0, coinsCollected: 0, drifts: 0, bumps: 0, topSpeed: 0 },
};

function playableRacers() { return RACERS.filter((r) => r.playable); }
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function lerp(a, b, t) { return a + (b - a) * t; }
function angleWrap(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
function fmtTime(seconds) {
  if (!isFinite(seconds) || seconds == null) return '--:--.---';
  const m = Math.floor(seconds / 60);
  const s = seconds - m * 60;
  return `${m}:${s.toFixed(3).padStart(6, '0')}`;
}
function announce(text) { if (statusEl) statusEl.textContent = text; }

// ------------------------------------------------------------- race setup
function loadTrack(index) {
  G.trackIndex = index;
  G.track = buildTrack(TRACKS[index]);
  G.worldCanvas = paintWorld(G.track, SEED + index * 101);
}

function makeKart(racer, gridSlot, isPlayer) {
  const row = Math.floor(gridSlot / 2);
  const col = gridSlot % 2 === 0 ? -1 : 1;
  const s = -34 - row * 30;
  const lat = col * G.track.width * 0.24;
  const p = pointAt(G.track, s, lat);
  return {
    racer, isPlayer, gridSlot,
    x: p.x, y: p.y, angle: p.angle,
    vx: 0, vy: 0, speed: 0,
    idx: ((Math.round(s) % SAMPLES) + SAMPLES) % SAMPLES,
    lat, prog: s,               // unwrapped progress in samples
    lap: 1, lapStart: 0, lapTimes: [], bestLap: null,
    position: gridSlot + 1,
    coins: 0, item: null, itemTimer: 0,
    boost: 0, boostPower: 0, shield: 0, ink: 0, magnet: 0, spin: 0, lantern: 0,
    drift: 0, driftDir: 0, drifting: false,
    offTrack: false, finished: false, finishTime: null,
    ai: isPlayer ? null : { ...AI_PROFILES[racer.id], laneSeed: rng() * 100, thinkAt: 0, targetLat: lat },
    steerVis: 0, wheelSpin: 0, bobPhase: rng() * Math.PI * 2,
    wrongWay: false, lastPosition: gridSlot + 1, positionFlash: 0,
  };
}

function setupRace() {
  const chosen = playableRacers()[G.kartIndex];
  // Player starts 5th on the grid: close enough to see the leaders,
  // far enough back that the first lap is a proper fight.
  const order = RACERS.filter((r) => r.id !== chosen.id);
  // Shuffle rivals deterministically so the grid varies by seed.
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const grid = [...order.slice(0, 4), chosen, ...order.slice(4)];
  G.karts = grid.map((racer, slot) => makeKart(racer, slot, racer.id === chosen.id));
  G.player = G.karts.find((k) => k.isPlayer);

  // Lantern crates: rows of three across the track at the fractions the
  // track designer chose. Each crate respawns a few seconds after pickup.
  G.crates = [];
  for (const frac of G.track.def.itemRows) {
    for (const latFrac of [-0.28, 0, 0.28]) {
      const s = frac * SAMPLES;
      const p = pointAt(G.track, s, latFrac * G.track.width);
      G.crates.push({ s, lat: latFrac * G.track.width, x: p.x, y: p.y, active: true, respawn: 0, phase: rng() * Math.PI * 2 });
    }
  }
  // Coin arcs: strings of five along a gentle curve, offset from the
  // racing line so collecting them is a small detour with a payoff.
  G.coins = [];
  for (const frac of G.track.def.coinArcs) {
    const baseLat = (rng() < 0.5 ? -1 : 1) * G.track.width * (0.18 + rng() * 0.14);
    for (let i = 0; i < 5; i++) {
      const s = frac * SAMPLES + i * 7;
      const lat = baseLat + Math.sin(i / 4 * Math.PI) * G.track.width * 0.12 * Math.sign(baseLat);
      const p = pointAt(G.track, s, lat);
      G.coins.push({ s, lat, x: p.x, y: p.y, active: true, respawn: 0, phase: rng() * Math.PI * 2, pullX: 0, pullY: 0 });
    }
  }
  G.slicks = [];
  G.particles = [];
  G.skids = [];
  G.floaters = [];
  G.raceTime = 0;
  G.results = [];
  G.stats = { itemsUsed: 0, coinsCollected: 0, drifts: 0, bumps: 0, topSpeed: 0 };
  G.commentary = COMMENTARY[0];
  G.commentaryUntil = 6;
  G.commentaryIndex = 0;
  updatePositions();
  snapCameraToPlayer(0.72);
}

function startCountdown() {
  setupRace();
  G.screen = 'countdown';
  G.countdown = 3.9;
  G.countdownShown = 4;
  announce(`${GAME_TITLE}: ${G.track.def.name}, ${LAPS} laps. Countdown starting.`);
}

// -------------------------------------------------------------- positions
function updatePositions() {
  const sorted = [...G.karts].sort((a, b) => {
    if (a.finished && b.finished) return a.finishTime - b.finishTime;
    if (a.finished) return -1;
    if (b.finished) return 1;
    return b.prog - a.prog;
  });
  sorted.forEach((kart, i) => {
    if (kart.position !== i + 1 && G.screen === 'race' && kart.isPlayer) {
      kart.positionFlash = 1.6;
    }
    kart.lastPosition = kart.position;
    kart.position = i + 1;
  });
  return sorted;
}

// ------------------------------------------------------------------ items
function drawItem(kart) {
  const band = kart.position <= 2 ? 0 : kart.position <= 5 ? 1 : 2;
  let total = 0;
  for (const id of ITEM_IDS) total += ITEMS[id].weight[band];
  let roll = rng() * total;
  for (const id of ITEM_IDS) {
    roll -= ITEMS[id].weight[band];
    if (roll <= 0) return id;
  }
  return 'pepper';
}

function grantItem(kart) {
  if (kart.item) return;
  kart.item = drawItem(kart);
  if (kart.ai) kart.itemTimer = kart.ai.itemDelay[0] + rng() * (kart.ai.itemDelay[1] - kart.ai.itemDelay[0]);
  if (kart.isPlayer) {
    toast(`Picked up ${ITEMS[kart.item].name}!  SPACE / click to use`);
    sound.pickup();
  }
  burst(kart.x, kart.y - 14, ITEMS[kart.item].colour, 10, 90);
}

function useItem(kart) {
  if (!kart.item || kart.finished) return;
  const id = kart.item;
  kart.item = null;
  if (kart.isPlayer) G.stats.itemsUsed++;
  const ahead = nearestAhead(kart);
  switch (id) {
    case 'pepper':
      kart.boost = Math.max(kart.boost, 3.0);
      kart.boostPower = Math.max(kart.boostPower, 1.0);
      if (kart.isPlayer) { sound.boost(); floater(kart, 'COMET PEPPER!', '#ff7043'); }
      break;
    case 'lantern':
      kart.boost = Math.max(kart.boost, 5.0);
      kart.boostPower = Math.max(kart.boostPower, 0.85);
      kart.lantern = 5.0;
      if (kart.isPlayer) { sound.boost(); floater(kart, 'GUIDING LANTERN!', '#ffb300'); }
      break;
    case 'bubble':
      kart.shield = 12;
      if (kart.isPlayer) { sound.shieldUp(); floater(kart, 'BUBBLE SHIELD', '#4fc3f7'); }
      break;
    case 'magnet':
      kart.magnet = 8;
      if (kart.isPlayer) { sound.magnet(); floater(kart, 'COIN MAGNET', '#ef5350'); }
      break;
    case 'soap': {
      const bx = kart.x - Math.cos(kart.angle) * 34;
      const by = kart.y - Math.sin(kart.angle) * 34;
      G.slicks.push({ x: bx, y: by, owner: kart, age: 0, life: 22 });
      if (kart.isPlayer) { sound.soapDrop(); floater(kart, 'SOAP SLICK!', '#aed581'); }
      break;
    }
    case 'ink': {
      const target = ahead || nearestBehind(kart);
      if (target) hitKart(target, 'ink', kart);
      else if (kart.isPlayer) floater(kart, 'INK — NO TARGET', '#9575cd');
      if (kart.isPlayer) sound.inkHit();
      break;
    }
  }
}

function nearestAhead(kart) {
  let best = null, bestGap = Infinity;
  for (const other of G.karts) {
    if (other === kart || other.finished) continue;
    const gap = other.prog - kart.prog;
    if (gap > 0 && gap < bestGap) { bestGap = gap; best = other; }
  }
  return bestGap < SAMPLES * 0.45 ? best : null;
}
function nearestBehind(kart) {
  let best = null, bestGap = Infinity;
  for (const other of G.karts) {
    if (other === kart || other.finished) continue;
    const gap = kart.prog - other.prog;
    if (gap > 0 && gap < bestGap) { bestGap = gap; best = other; }
  }
  return best;
}

// A hit lands unless a bubble shield pops instead. Ink slows and blinds,
// soap spins the kart right around.
function hitKart(kart, kind, from) {
  if (kart.finished || kart.spin > 0) return;
  if (kart.shield > 0) {
    kart.shield = 0;
    burst(kart.x, kart.y, '#b3e5fc', 22, 160);
    if (kart.isPlayer) { sound.shieldPop(); toast('Bubble Shield popped — saved!'); }
    if (from && from.isPlayer) toast(`${kart.racer.name}'s shield blocked it!`);
    return;
  }
  if (kind === 'ink') {
    kart.ink = 3.2;
    burst(kart.x, kart.y, '#311b92', 26, 170);
    if (kart.isPlayer) { sound.inkHit(); toast('Ink Splash! You are slowed and spotty.'); }
    if (from && from.isPlayer) floater(kart, 'INKED!', '#9575cd');
  } else if (kind === 'soap') {
    kart.spin = 1.5;
    burst(kart.x, kart.y, '#dcedc8', 24, 150);
    if (kart.isPlayer) { sound.spin(); toast('Soap Slick! You spun out!'); }
    if (from && from.isPlayer) floater(kart, 'SPUN OUT!', '#aed581');
  }
}

// -------------------------------------------------------------- particles
function burst(x, y, colour, count, power) {
  for (let i = 0; i < count; i++) {
    const a = rng() * Math.PI * 2;
    const v = power * (0.3 + rng() * 0.9);
    G.particles.push({
      x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 30,
      life: 0.45 + rng() * 0.55, maxLife: 1, size: 2.5 + rng() * 4.5,
      colour, gravity: 130, kind: 'dot',
    });
  }
  if (G.particles.length > 900) G.particles.splice(0, G.particles.length - 900);
}
function floater(kart, text, colour) {
  G.floaters.push({ x: kart.x, y: kart.y - 44, text, colour, life: 1.5 });
}
function toast(text) { G.toast = { text, until: G.time + 2.6 }; }
function banner(text, sub = '') { G.banner = { text, sub, until: G.time + 2.4 }; }

// ---------------------------------------------------------------- physics
// Arcade kart model: velocity is kept as a vector; the engine pushes along
// the heading, grip bleeds off sideways velocity, and drifting deliberately
// keeps the slide alive while charging a boost. Stats, coins, boost, ink,
// off-track surface and rubber-banding all scale the top speed.

function topSpeed(kart) {
  const st = kart.racer.stats;
  let top = 335 + st.speed * 17;                    // 437..505 units/s
  top += Math.min(kart.coins, 12) * 3.2;            // coins are speed
  if (kart.boost > 0) top += 150 * kart.boostPower;
  if (kart.ink > 0) top *= 0.52;
  if (kart.offTrack) top *= 0.42 + st.grip * 0.022; // Mossback forgives
  if (kart.ai) {
    top *= kart.ai.skill * G.difficulty.aiSpeed;
    // Rubber-banding: rivals far behind get a quiet tailwind, leaders a
    // gentle headwind, so the pack stays a pack. Scaled by difficulty.
    const gap = G.player ? kart.prog - G.player.prog : 0;
    const band = clamp(-gap / (SAMPLES * 0.55), -1, 1) * 0.085 * G.difficulty.rubber;
    top *= 1 + band;
  }
  return top;
}

function driveKart(kart, input, dt) {
  const st = kart.racer.stats;
  const fx = Math.cos(kart.angle), fy = Math.sin(kart.angle);
  const forwardSpeed = kart.vx * fx + kart.vy * fy;
  kart.speed = forwardSpeed;

  if (kart.spin > 0) {
    kart.spin -= dt;
    kart.angle += dt * 11 * (kart.spin > 0.75 ? 1 : 0.4);
    kart.vx *= Math.pow(0.12, dt);
    kart.vy *= Math.pow(0.12, dt);
    moveKart(kart, dt);
    return;
  }

  // Steering authority grows with speed, then tapers at the very top end.
  const speedFrac = clamp(Math.abs(forwardSpeed) / 460, 0, 1);
  let turnRate = (1.55 + st.grip * 0.14) * clamp(Math.abs(forwardSpeed) / 130, 0, 1);
  if (kart.lantern > 0) turnRate *= 1.35;

  // Drift: hold drift + steer at speed. The kart yaws harder, slides,
  // throws sparks, and charges a boost released with the drift key.
  const wantsDrift = input.drift && Math.abs(input.steer) > 0.15 && forwardSpeed > 215 && !kart.offTrack;
  if (wantsDrift && !kart.drifting) {
    kart.drifting = true;
    kart.driftDir = Math.sign(input.steer);
    kart.drift = 0;
    if (kart.isPlayer) G.stats.drifts++;
  }
  if (kart.drifting) {
    if (!input.drift || forwardSpeed < 150) {
      // Release: pay out the charged boost.
      const tier = kart.drift > 1.5 ? 2 : kart.drift > 0.75 ? 1 : 0;
      if (tier > 0) {
        kart.boost = Math.max(kart.boost, 0.65 + tier * 0.55);
        kart.boostPower = Math.max(kart.boostPower, 0.55 + tier * 0.3);
        if (kart.isPlayer) { sound.driftBoost(tier); floater(kart, tier === 2 ? 'SUPER DRIFT BOOST!' : 'DRIFT BOOST!', '#ffd23f'); }
      }
      kart.drifting = false;
      kart.drift = 0;
    } else {
      kart.drift += dt * (0.72 + st.drift * 0.055);
      turnRate *= 1.5;
      if (rng() < 0.85) {
        const colour = kart.drift > 1.5 ? '#ff7043' : kart.drift > 0.75 ? '#ffd23f' : '#b3e5fc';
        G.particles.push({
          x: kart.x - fx * 20 + (rng() - 0.5) * 16, y: kart.y - fy * 20 + (rng() - 0.5) * 16,
          vx: -fx * 60 + (rng() - 0.5) * 90, vy: -fy * 60 + (rng() - 0.5) * 90,
          life: 0.3 + rng() * 0.25, maxLife: 0.55, size: 2 + rng() * 3.4,
          colour, gravity: 0, kind: 'spark',
        });
      }
      G.skids.push({ x: kart.x - fx * 16, y: kart.y - fy * 16, angle: kart.angle, life: 5 });
      if (G.skids.length > 700) G.skids.splice(0, G.skids.length - 700);
    }
  }

  const steer = kart.drifting ? kart.driftDir * Math.max(0.55, Math.abs(input.steer)) : input.steer;
  kart.angle += steer * turnRate * dt * (forwardSpeed < 0 ? -1 : 1);
  kart.steerVis = lerp(kart.steerVis, steer, clamp(dt * 10, 0, 1));

  // Engine / brake / reverse.
  const top = topSpeed(kart);
  const accel = 190 + st.accel * 30 + (kart.boost > 0 ? 330 * kart.boostPower : 0);
  if (input.throttle > 0) {
    const headroom = clamp(1 - forwardSpeed / Math.max(top, 1), 0, 1);
    kart.vx += fx * accel * (0.35 + headroom) * input.throttle * dt;
    kart.vy += fy * accel * (0.35 + headroom) * input.throttle * dt;
  }
  if (input.brake > 0) {
    if (forwardSpeed > 24) {
      kart.vx -= fx * 520 * input.brake * dt;
      kart.vy -= fy * 520 * input.brake * dt;
    } else {
      kart.vx -= fx * 190 * input.brake * dt;
      kart.vy -= fy * 190 * input.brake * dt;
    }
  }

  // Grip: kill sideways velocity. Drifting keeps a controlled slide;
  // grass is slippery and slow; the guiding lantern is glue.
  const nfx = Math.cos(kart.angle), nfy = Math.sin(kart.angle);
  const fSpeed = kart.vx * nfx + kart.vy * nfy;
  const latX = kart.vx - nfx * fSpeed, latY = kart.vy - nfy * fSpeed;
  let gripRate = kart.drifting ? 2.1 : 5.2 + st.grip * 0.55;
  if (kart.offTrack) gripRate *= 0.55;
  if (kart.lantern > 0) gripRate *= 1.8;
  const keep = Math.exp(-gripRate * dt);
  kart.vx = nfx * fSpeed + latX * keep;
  kart.vy = nfy * fSpeed + latY * keep;

  // Rolling drag, stronger off-track and in reverse.
  const drag = kart.offTrack ? 0.85 : 0.22;
  const dragKeep = Math.exp(-drag * dt);
  kart.vx *= dragKeep;
  kart.vy *= dragKeep;
  const maxReverse = -135;
  const newForward = kart.vx * nfx + kart.vy * nfy;
  if (newForward < maxReverse) {
    kart.vx -= nfx * (newForward - maxReverse);
    kart.vy -= nfy * (newForward - maxReverse);
  }

  // Exhaust puffs and boost flames.
  if (kart.boost > 0 && rng() < 0.9) {
    G.particles.push({
      x: kart.x - nfx * 26, y: kart.y - nfy * 26,
      vx: -nfx * 190 + (rng() - 0.5) * 60, vy: -nfy * 190 + (rng() - 0.5) * 60,
      life: 0.32, maxLife: 0.32, size: 7 + rng() * 8,
      colour: rng() < 0.5 ? '#ff9800' : '#ffd23f', gravity: 0, kind: 'flame',
    });
  } else if (input.throttle > 0 && rng() < 0.28) {
    G.particles.push({
      x: kart.x - nfx * 24, y: kart.y - nfy * 24,
      vx: -nfx * 46 + (rng() - 0.5) * 26, vy: -nfy * 46 + (rng() - 0.5) * 26 - 12,
      life: 0.55, maxLife: 0.55, size: 4 + rng() * 5,
      colour: 'rgba(236,239,241,0.8)', gravity: -26, kind: 'smoke',
    });
  }
  if (kart.offTrack && Math.abs(fSpeed) > 120 && rng() < 0.75) {
    G.particles.push({
      x: kart.x + (rng() - 0.5) * 26, y: kart.y + (rng() - 0.5) * 26,
      vx: -kart.vx * 0.25 + (rng() - 0.5) * 70, vy: -kart.vy * 0.25 - 40,
      life: 0.6, maxLife: 0.6, size: 3.5 + rng() * 5,
      colour: G.track.def.id === 'coral-dunes' ? '#f2dd9b' : '#8a6d3b',
      gravity: 170, kind: 'dot',
    });
  }

  moveKart(kart, dt);
  kart.wheelSpin += fSpeed * dt * 0.09;
  if (kart.isPlayer) G.stats.topSpeed = Math.max(G.stats.topSpeed, Math.abs(fSpeed));
}

function moveKart(kart, dt) {
  kart.x += kart.vx * dt;
  kart.y += kart.vy * dt;
  // Progress tracking: nearest centreline sample in a window around the
  // last one, unwrapped so laps accumulate instead of wrapping.
  const near = nearestOnTrack(G.track, kart.x, kart.y, kart.idx);
  let delta = near.idx - kart.idx;
  if (delta > SAMPLES / 2) delta -= SAMPLES;
  if (delta < -SAMPLES / 2) delta += SAMPLES;
  kart.prog += delta;
  kart.idx = near.idx;
  kart.lat = near.lat;
  kart.offTrack = Math.abs(near.lat) > G.track.width / 2 + 4;

  const newLap = clamp(Math.floor(kart.prog / SAMPLES) + 1, 1, LAPS);
  if (newLap > kart.lap && !kart.finished) {
    const lapTime = G.raceTime - kart.lapStart;
    kart.lapTimes.push(lapTime);
    if (!kart.bestLap || lapTime < kart.bestLap) kart.bestLap = lapTime;
    kart.lapStart = G.raceTime;
    kart.lap = newLap;
    if (kart.isPlayer) {
      if (newLap === LAPS) { banner('FINAL LAP!', 'Bring it home — the lanterns are watching'); sound.lapBell(true); }
      else { banner(`LAP ${newLap} / ${LAPS}`, `Last lap ${fmtTime(lapTime)}`); sound.lapBell(false); }
    }
  }
  if (!kart.finished && kart.prog >= LAPS * SAMPLES) {
    kart.finished = true;
    kart.finishTime = G.raceTime;
    const lapTime = G.raceTime - kart.lapStart;
    kart.lapTimes.push(lapTime);
    if (!kart.bestLap || lapTime < kart.bestLap) kart.bestLap = lapTime;
    burst(kart.x, kart.y, '#ffd23f', 42, 240);
    if (kart.isPlayer) finishRace();
    else if (G.player && !G.player.finished) toast(`${kart.racer.name} finished ${ORDINALS[updatePositions().indexOf(kart)] || ''}`.trim());
  }
  // Wrong-way detection for the HUD warning.
  const tan = G.track.tan[kart.idx];
  kart.wrongWay = (Math.cos(kart.angle) * tan.x + Math.sin(kart.angle) * tan.y) < -0.45 && Math.abs(kart.speed) > 70;
}

// Kart-to-kart bumping: soft circle collision, heavier kart wins the shove.
function collideKarts() {
  for (let i = 0; i < G.karts.length; i++) {
    for (let j = i + 1; j < G.karts.length; j++) {
      const a = G.karts[i], b = G.karts[j];
      const dx = b.x - a.x, dy = b.y - a.y;
      const dist = Math.hypot(dx, dy);
      const minDist = 40;
      if (dist === 0 || dist >= minDist) continue;
      const nx = dx / dist, ny = dy / dist;
      const overlap = (minDist - dist) / 2;
      const wa = a.racer.stats.weight, wb = b.racer.stats.weight;
      a.x -= nx * overlap * (wb / (wa + wb)) * 2 * 0.5;
      a.y -= ny * overlap * (wb / (wa + wb)) * 2 * 0.5;
      b.x += nx * overlap * (wa / (wa + wb)) * 2 * 0.5;
      b.y += ny * overlap * (wa / (wa + wb)) * 2 * 0.5;
      const relVx = b.vx - a.vx, relVy = b.vy - a.vy;
      const closing = relVx * nx + relVy * ny;
      if (closing < 0) {
        const impulse = -closing * 0.62;
        a.vx -= nx * impulse * (wb / (wa + wb));
        a.vy -= ny * impulse * (wb / (wa + wb));
        b.vx += nx * impulse * (wa / (wa + wb));
        b.vy += ny * impulse * (wa / (wa + wb));
        if ((a.isPlayer || b.isPlayer) && -closing > 90) {
          sound.bump();
          G.stats.bumps++;
          burst((a.x + b.x) / 2, (a.y + b.y) / 2, '#ffe082', 8, 110);
        }
      }
    }
  }
}

// --------------------------------------------------------------------- AI
// Rivals chase a point on the centreline ahead of them, offset to a lane
// that wanders with their personality and shifts to overtake. Braking is
// driven by the precomputed curvature; items are spent on a timer with an
// aggression check, and the best drivers drift the long corners.
function aiInput(kart, dt) {
  const ai = kart.ai;
  const speed = Math.abs(kart.speed);
  const lookAhead = 26 + speed * 0.085;
  // Lane choice, refreshed a few times a second: wander + overtake offset
  // + crate/coin greed for the keen ones.
  ai.thinkAt -= dt;
  if (ai.thinkAt <= 0) {
    ai.thinkAt = 0.24 + rng() * 0.2;
    let lane = Math.sin(G.raceTime * 0.35 + ai.laneSeed) * ai.wobble;
    const ahead = nearestAhead(kart);
    if (ahead && ahead.prog - kart.prog < 42) {
      lane = (ahead.lat > 0 ? -1 : 1) * G.track.width * 0.27;
    }
    if (!kart.item && rng() < 0.6) {
      for (const crate of G.crates) {
        if (!crate.active) continue;
        let gap = crate.s - kart.idx;
        if (gap < -SAMPLES / 2) gap += SAMPLES;
        if (gap > 6 && gap < 90) { lane = crate.lat; break; }
      }
    }
    if (rng() < 0.45) {
      // Coin greed: swing toward the next coin string when it is close.
      for (const coin of G.coins) {
        if (!coin.active) continue;
        let gap = coin.s - kart.idx;
        if (gap < -SAMPLES / 2) gap += SAMPLES;
        if (gap > 8 && gap < 70) { lane = coin.lat; break; }
      }
    }
    ai.targetLat = clamp(lane, -G.track.width * 0.36, G.track.width * 0.36);
    // Item spending.
    if (kart.item) {
      kart.itemTimer -= 0.3;
      const wantsUse = kart.item === 'ink'
        ? (nearestAhead(kart) && rng() < ai.aggression + 0.35)
        : kart.item === 'soap'
          ? (nearestBehind(kart) && nearestBehind(kart).prog > kart.prog - 60 && rng() < ai.aggression + 0.3)
          : rng() < 0.75;
      if (kart.itemTimer <= 0 && wantsUse) useItem(kart);
      else if (kart.itemTimer <= -2.5) useItem(kart);
    }
  }
  const target = pointAt(G.track, kart.idx + lookAhead, ai.targetLat);
  const desired = Math.atan2(target.y - kart.y, target.x - kart.x);
  const diff = angleWrap(desired - kart.angle);
  const steer = clamp(diff * 2.4, -1, 1);
  // Corner speed from curvature a little way ahead.
  const curveAhead = Math.max(
    G.track.curve[(kart.idx + 30) % SAMPLES],
    G.track.curve[(kart.idx + 55) % SAMPLES] * 0.9,
    G.track.curve[(kart.idx + 85) % SAMPLES] * 0.75,
  );
  const cornerSpeed = clamp(560 - curveAhead * 430, 185, 560) * (0.9 + ai.skill * 0.16);
  const throttle = speed < cornerSpeed ? 1 : 0;
  const brake = speed > cornerSpeed + 55 ? 0.85 : 0;
  const drift = Math.abs(diff) > 0.52 && speed > 300 && ai.skill > 0.96;
  return { throttle, brake, steer, drift };
}

function playerInput() {
  const k = G.keys;
  const steer = (k.has('a') || k.has('arrowleft') ? -1 : 0) + (k.has('d') || k.has('arrowright') ? 1 : 0);
  return {
    throttle: (k.has('w') || k.has('arrowup')) ? 1 : 0,
    brake: (k.has('s') || k.has('arrowdown')) ? 1 : 0,
    steer,
    drift: k.has('shift'),
  };
}

// ------------------------------------------------------------ race update
function updateRace(dt) {
  G.raceTime += dt;
  for (const kart of G.karts) {
    kart.boost = Math.max(0, kart.boost - dt);
    if (kart.boost === 0) kart.boostPower = 0;
    kart.shield = Math.max(0, kart.shield - dt);
    kart.ink = Math.max(0, kart.ink - dt);
    kart.magnet = Math.max(0, kart.magnet - dt);
    kart.lantern = Math.max(0, kart.lantern - dt);
    kart.positionFlash = Math.max(0, kart.positionFlash - dt);
    if (kart.finished) {
      // Finished karts cruise on autopilot so the world stays alive
      // behind the results screen.
      const cruise = aiInput(kart, dt);
      driveKart(kart, { ...cruise, throttle: Math.min(cruise.throttle, 0.55) }, dt);
      continue;
    }
    const input = kart.isPlayer && !G.autopilot ? playerInput() : aiInput(kart, dt);
    driveKart(kart, input, dt);
  }
  collideKarts();
  updatePickups(dt);
  updateEffects(dt);
  updatePositions();

  // Commentary ticker rotates while the race runs.
  if (G.raceTime > G.commentaryUntil) {
    G.commentaryIndex = (G.commentaryIndex + 1) % COMMENTARY.length;
    G.commentary = COMMENTARY[G.commentaryIndex];
    G.commentaryUntil = G.raceTime + 7;
  }
  // Camera: follow the player, looking a little way up the road, zooming
  // out slightly at boost speed.
  const p = G.player;
  const lookX = p.x + Math.cos(p.angle) * clamp(p.speed * 0.22, -40, 110);
  const lookY = p.y + Math.sin(p.angle) * clamp(p.speed * 0.22, -40, 110);
  const follow = 1 - Math.exp(-4.2 * dt);
  G.camera.x = lerp(G.camera.x, lookX, follow);
  G.camera.y = lerp(G.camera.y, lookY, follow);
  const targetZoom = p.boost > 0 ? 0.86 : 0.95;
  G.camera.zoom = lerp(G.camera.zoom, targetZoom, 1 - Math.exp(-2.2 * dt));
  sound.setEngine(clamp(Math.abs(p.speed) / 520, 0, 1), p.boost > 0, true);
}

function updatePickups(dt) {
  for (const crate of G.crates) {
    if (!crate.active) {
      crate.respawn -= dt;
      if (crate.respawn <= 0) crate.active = true;
      continue;
    }
    for (const kart of G.karts) {
      if (kart.finished || kart.item) continue;
      if (Math.hypot(kart.x - crate.x, kart.y - crate.y) < 34) {
        crate.active = false;
        crate.respawn = 5.5;
        grantItem(kart);
        break;
      }
    }
  }
  for (const coin of G.coins) {
    if (!coin.active) {
      coin.respawn -= dt;
      if (coin.respawn <= 0) { coin.active = true; coin.pullX = 0; coin.pullY = 0; }
      continue;
    }
    for (const kart of G.karts) {
      if (kart.finished) continue;
      const dx = kart.x - (coin.x + coin.pullX);
      const dy = kart.y - (coin.y + coin.pullY);
      const dist = Math.hypot(dx, dy);
      if (kart.magnet > 0 && dist < 190 && dist > 1) {
        coin.pullX += (dx / dist) * 420 * dt;
        coin.pullY += (dy / dist) * 420 * dt;
      }
      if (dist < 30) {
        coin.active = false;
        coin.respawn = 16;
        coin.pullX = 0; coin.pullY = 0;
        kart.coins = Math.min(kart.coins + 1, 20);
        burst(coin.x, coin.y, '#ffd23f', 7, 80);
        if (kart.isPlayer) {
          G.stats.coinsCollected++;
          sound.coin();
          if (kart.coins % 5 === 0) floater(kart, `${kart.coins} COINS — FASTER!`, '#ffd23f');
        }
        break;
      }
    }
  }
  for (let i = G.slicks.length - 1; i >= 0; i--) {
    const slick = G.slicks[i];
    slick.age += dt;
    if (slick.age > slick.life) { G.slicks.splice(i, 1); continue; }
    if (slick.age < 0.8) continue; // grace period for the dropper
    for (const kart of G.karts) {
      if (kart === slick.owner && slick.age < 2.2) continue;
      if (kart.finished || kart.spin > 0) continue;
      if (Math.hypot(kart.x - slick.x, kart.y - slick.y) < 30) {
        hitKart(kart, 'soap', slick.owner);
        G.slicks.splice(i, 1);
        break;
      }
    }
  }
}

function updateEffects(dt) {
  for (let i = G.particles.length - 1; i >= 0; i--) {
    const p = G.particles[i];
    p.life -= dt;
    if (p.life <= 0) { G.particles.splice(i, 1); continue; }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vy += (p.gravity || 0) * dt;
    p.vx *= Math.exp(-1.6 * dt);
  }
  for (let i = G.skids.length - 1; i >= 0; i--) {
    G.skids[i].life -= dt;
    if (G.skids[i].life <= 0) G.skids.splice(i, 1);
  }
  for (let i = G.floaters.length - 1; i >= 0; i--) {
    const f = G.floaters[i];
    f.life -= dt;
    f.y -= 42 * dt;
    if (f.life <= 0) G.floaters.splice(i, 1);
  }
}

function finishRace() {
  // Rivals still running get a projected time from their remaining
  // distance at their recent pace, so the results table is complete.
  const sorted = updatePositions();
  G.results = sorted.map((kart) => {
    let time = kart.finishTime;
    if (time == null) {
      const remainingSamples = Math.max(0, LAPS * SAMPLES - kart.prog);
      const remainingUnits = remainingSamples * G.track.spacing;
      const pace = clamp(Math.abs(kart.speed), 240, 470);
      time = G.raceTime + remainingUnits / pace;
    }
    return { kart, time, projected: kart.finishTime == null };
  }).sort((a, b) => a.time - b.time);
  G.screen = 'finish';
  G.finishedAt = G.time;
  const place = G.results.findIndex((r) => r.kart.isPlayer) + 1;
  announce(`Finished ${ORDINALS[place - 1]} of ${FIELD_SIZE} in ${fmtTime(G.player.finishTime)}.`);
  if (place === 1) { sound.fanfare(); banner('🏆 YOU WIN!', 'First across the line — champion of the festival'); }
  else if (place <= 3) { sound.fanfare(); banner(`${ORDINALS[place - 1]} PLACE!`, 'On the podium under the lanterns'); }
  else { sound.sadTrombone(); banner(`${ORDINALS[place - 1]} PLACE`, 'The lanterns will light your comeback'); }
  // Confetti rain over the player.
  for (let i = 0; i < 130; i++) {
    G.particles.push({
      x: G.player.x + (rng() - 0.5) * 620, y: G.player.y - 320 - rng() * 240,
      vx: (rng() - 0.5) * 60, vy: 60 + rng() * 110,
      life: 2.6 + rng() * 1.6, maxLife: 4, size: 3.5 + rng() * 4.5,
      colour: G.track.def.theme.banner[Math.floor(rng() * G.track.def.theme.banner.length)],
      gravity: 46, kind: 'confetti', rot: rng() * Math.PI,
    });
  }
}

function snapCameraToPlayer(zoom) {
  if (!G.player) return;
  G.camera.x = G.player.x;
  G.camera.y = G.player.y;
  if (zoom) G.camera.zoom = zoom;
}

// ================================================================ rendering
// Everything is drawn with canvas paths — no image assets. The world is a
// pre-painted offscreen canvas (world.js); karts, crates, coins, effects
// and the HUD are vector-drawn each frame so they stay crisp at any zoom.

function worldToScreen(x, y) {
  return {
    x: VIEW_W / 2 + (x - G.camera.x) * G.camera.zoom,
    y: VIEW_H / 2 + (y - G.camera.y) * G.camera.zoom,
  };
}

function drawWorld() {
  const theme = G.track.def.theme;
  const sky = ctx.createLinearGradient(0, 0, 0, VIEW_H);
  sky.addColorStop(0, theme.sky[0]);
  sky.addColorStop(0.55, theme.sky[1]);
  sky.addColorStop(1, theme.sky[2]);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);

  ctx.save();
  ctx.translate(VIEW_W / 2, VIEW_H / 2);
  ctx.scale(G.camera.zoom, G.camera.zoom);
  ctx.translate(-G.camera.x, -G.camera.y);
  ctx.drawImage(G.worldCanvas, G.track.bounds.x, G.track.bounds.y);

  // Skid marks left by drifting.
  for (const skid of G.skids) {
    ctx.save();
    ctx.translate(skid.x, skid.y);
    ctx.rotate(skid.angle);
    ctx.globalAlpha = clamp(skid.life / 5, 0, 1) * 0.4;
    ctx.fillStyle = '#14161a';
    ctx.fillRect(-9, -13, 18, 5);
    ctx.fillRect(-9, 8, 18, 5);
    ctx.restore();
  }
  ctx.globalAlpha = 1;

  // Soap slicks: glossy green puddles with bubbles.
  for (const slick of G.slicks) {
    const pulse = 1 + Math.sin(G.time * 5 + slick.x) * 0.06;
    ctx.save();
    ctx.translate(slick.x, slick.y);
    ctx.scale(pulse, pulse);
    ctx.fillStyle = 'rgba(174,213,129,0.85)';
    ctx.beginPath();
    ctx.ellipse(0, 0, 27, 19, slick.x * 0.01, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    for (const [bx, by, br] of [[-12, -5, 6], [4, 3, 8], [14, -7, 5], [-3, -10, 4]]) {
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // Coins: spinning gold discs with a star stamp.
  for (const coin of G.coins) {
    if (!coin.active) continue;
    const x = coin.x + coin.pullX, y = coin.y + coin.pullY;
    const spin = Math.abs(Math.cos(G.time * 3.4 + coin.phase));
    const bob = Math.sin(G.time * 2.6 + coin.phase) * 2.5;
    ctx.save();
    ctx.translate(x, y + bob);
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.beginPath();
    ctx.ellipse(2, 12 - bob, 11, 4, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.scale(0.28 + spin * 0.72, 1);
    const gold = ctx.createRadialGradient(-4, -5, 2, 0, 0, 14);
    gold.addColorStop(0, '#fff59d');
    gold.addColorStop(0.6, '#ffd23f');
    gold.addColorStop(1, '#f39c12');
    ctx.fillStyle = gold;
    ctx.beginPath();
    ctx.arc(0, 0, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#b9770e';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#b9770e';
    ctx.font = '900 14px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('★', 0, 1);
    ctx.restore();
  }

  // Lantern crates: glowing festival boxes with a question lantern.
  for (const crate of G.crates) {
    if (!crate.active) continue;
    const bob = Math.sin(G.time * 2.8 + crate.phase) * 4;
    const glowPulse = 0.75 + Math.sin(G.time * 4 + crate.phase) * 0.25;
    ctx.save();
    ctx.translate(crate.x, crate.y);
    const glow = ctx.createRadialGradient(0, bob, 4, 0, bob, 52);
    glow.addColorStop(0, `rgba(255,213,79,${0.55 * glowPulse})`);
    glow.addColorStop(1, 'rgba(255,213,79,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, bob, 52, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.beginPath();
    ctx.ellipse(3, 17, 20, 7, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.translate(0, bob);
    ctx.rotate(Math.sin(G.time * 1.7 + crate.phase) * 0.09);
    const boxGrad = ctx.createLinearGradient(-19, -19, 19, 19);
    boxGrad.addColorStop(0, '#ffecb3');
    boxGrad.addColorStop(0.5, '#ffb300');
    boxGrad.addColorStop(1, '#ff6f00');
    ctx.fillStyle = boxGrad;
    roundRect(ctx, -19, -19, 38, 38, 8);
    ctx.fill();
    ctx.strokeStyle = '#8d4e00';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(141,78,0,0.65)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-19, 0); ctx.lineTo(19, 0);
    ctx.moveTo(0, -19); ctx.lineTo(0, 19);
    ctx.stroke();
    ctx.fillStyle = '#5d3400';
    ctx.font = '900 25px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('?', 0, 2);
    ctx.restore();
  }

  // Particles under the karts (smoke, dust, skids sparks).
  drawParticles(false);

  // Karts, painter-sorted by y so overlaps look right.
  const sorted = [...G.karts].sort((a, b) => a.y - b.y);
  for (const kart of sorted) drawKartInWorld(kart);

  // Particles over the karts (flames, confetti, bursts).
  drawParticles(true);

  // Floating text popups.
  for (const f of G.floaters) {
    ctx.save();
    ctx.globalAlpha = clamp(f.life / 1.5, 0, 1);
    ctx.font = '900 21px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.lineWidth = 5;
    ctx.strokeStyle = 'rgba(20,22,26,0.85)';
    ctx.strokeText(f.text, f.x, f.y);
    ctx.fillStyle = f.colour;
    ctx.fillText(f.text, f.x, f.y);
    ctx.restore();
  }
  ctx.restore();

  // Drifting cloud shadows and a soft dusk vignette, in screen space.
  ctx.save();
  ctx.fillStyle = 'rgba(30,30,70,0.055)';
  for (let i = 0; i < 4; i++) {
    const cx = ((G.time * (9 + i * 4) + i * 420) % (VIEW_W + 520)) - 260;
    const cy = 90 + i * 165 + Math.sin(G.time * 0.2 + i) * 24;
    ctx.beginPath();
    ctx.ellipse(cx, cy, 230, 74, 0.25, 0, Math.PI * 2);
    ctx.fill();
  }
  const vignette = ctx.createRadialGradient(VIEW_W / 2, VIEW_H / 2, VIEW_H * 0.42, VIEW_W / 2, VIEW_H / 2, VIEW_H * 0.95);
  vignette.addColorStop(0, 'rgba(20,10,40,0)');
  vignette.addColorStop(1, 'rgba(20,10,40,0.28)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  ctx.restore();
}

function drawParticles(over) {
  for (const p of G.particles) {
    const isOver = p.kind === 'flame' || p.kind === 'confetti' || p.kind === 'spark';
    if (isOver !== over) continue;
    const alpha = clamp(p.life / (p.maxLife || 1), 0, 1);
    ctx.save();
    ctx.globalAlpha = alpha * (p.kind === 'smoke' ? 0.5 : 0.95);
    ctx.fillStyle = p.colour;
    if (p.kind === 'confetti') {
      ctx.translate(p.x, p.y);
      ctx.rotate((p.rot || 0) + G.time * 4);
      ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
    } else if (p.kind === 'spark') {
      ctx.strokeStyle = p.colour;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x - p.vx * 0.045, p.y - p.vy * 0.045);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * (p.kind === 'smoke' ? 1.6 - alpha * 0.6 : 1), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}

// One kart, drawn top-down around the origin facing +x. Used in the world,
// on the select cards and on the podium, so the field looks consistent.
function drawKartShape(racer, steerVis, wheelSpin, opts = {}) {
  const scale = opts.scale || 1;
  ctx.save();
  ctx.scale(scale, scale);
  // Shadow
  ctx.fillStyle = 'rgba(0,0,0,0.28)';
  ctx.beginPath();
  ctx.ellipse(3, 7, 30, 19, 0, 0, Math.PI * 2);
  ctx.fill();
  // Wheels (front pair steers)
  const wheel = (x, y, steer) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(steer);
    ctx.fillStyle = '#1b1e24';
    roundRect(ctx, -10, -5.5, 20, 11, 4);
    ctx.fill();
    ctx.fillStyle = '#eceff1';
    ctx.beginPath();
    ctx.arc(0, 0, 4.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#90a4ae';
    ctx.lineWidth = 1.6;
    const a = wheelSpin || 0;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * 4, Math.sin(a) * 4);
    ctx.lineTo(-Math.cos(a) * 4, -Math.sin(a) * 4);
    ctx.moveTo(Math.cos(a + 1.57) * 4, Math.sin(a + 1.57) * 4);
    ctx.lineTo(-Math.cos(a + 1.57) * 4, -Math.sin(a + 1.57) * 4);
    ctx.stroke();
    ctx.restore();
  };
  wheel(17, -17, steerVis * 0.5);
  wheel(17, 17, steerVis * 0.5);
  wheel(-17, -18, 0);
  wheel(-17, 18, 0);
  // Body: nose cone, side pods, cockpit surround, rear wing.
  const bodyGrad = ctx.createLinearGradient(0, -19, 0, 19);
  bodyGrad.addColorStop(0, racer.body);
  bodyGrad.addColorStop(0.5, racer.body);
  bodyGrad.addColorStop(1, shade(racer.body, -38));
  ctx.fillStyle = bodyGrad;
  ctx.beginPath();
  ctx.moveTo(31, 0);
  ctx.quadraticCurveTo(28, -13, 12, -16);
  ctx.lineTo(-14, -17);
  ctx.quadraticCurveTo(-26, -16, -26, -7);
  ctx.lineTo(-26, 7);
  ctx.quadraticCurveTo(-26, 16, -14, 17);
  ctx.lineTo(12, 16);
  ctx.quadraticCurveTo(28, 13, 31, 0);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.35)';
  ctx.lineWidth = 1.8;
  ctx.stroke();
  // Racing stripe and nose number roundel.
  ctx.fillStyle = racer.trim;
  ctx.beginPath();
  ctx.moveTo(30, 0);
  ctx.quadraticCurveTo(24, -6, 8, -6.5);
  ctx.lineTo(-24, -6.5);
  ctx.lineTo(-24, 6.5);
  ctx.lineTo(8, 6.5);
  ctx.quadraticCurveTo(24, 6, 30, 0);
  ctx.closePath();
  ctx.globalAlpha = 0.9;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(19, 0, 8.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.3)';
  ctx.stroke();
  ctx.fillStyle = '#1d2733';
  ctx.font = '900 11px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(racer.number), 19, 0.5);
  // Side pods.
  ctx.fillStyle = shade(racer.body, -24);
  roundRect(ctx, -13, -19, 22, 6, 3);
  ctx.fill();
  roundRect(ctx, -13, 13, 22, 6, 3);
  ctx.fill();
  // Rear wing on struts.
  ctx.fillStyle = '#263238';
  ctx.fillRect(-27, -8, 5, 4);
  ctx.fillRect(-27, 4, 5, 4);
  ctx.fillStyle = racer.trim;
  roundRect(ctx, -32, -20, 8, 40, 3);
  ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.3)';
  ctx.stroke();
  // Seat, driver suit, arms to the wheel, helmet with visor stripe.
  ctx.fillStyle = '#263238';
  ctx.beginPath();
  ctx.ellipse(-6, 0, 13, 10.5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = racer.suit;
  ctx.beginPath();
  ctx.ellipse(-7, 0, 9.5, 8.6, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = racer.suit;
  ctx.lineWidth = 4.6;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-4, -7);
  ctx.quadraticCurveTo(3, -8, 6, -4.5);
  ctx.moveTo(-4, 7);
  ctx.quadraticCurveTo(3, 8, 6, 4.5);
  ctx.stroke();
  ctx.strokeStyle = '#14161a';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(7, 0, 6.4, -1.25, 1.25);
  ctx.stroke();
  const helmetGrad = ctx.createRadialGradient(-9, -4, 2, -6, 0, 11);
  helmetGrad.addColorStop(0, '#ffffff');
  helmetGrad.addColorStop(0.35, racer.helmet);
  helmetGrad.addColorStop(1, shade(racer.body, -10));
  ctx.fillStyle = helmetGrad;
  ctx.beginPath();
  ctx.arc(-6, 0, 9.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.3)';
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.fillStyle = racer.body;
  ctx.beginPath();
  ctx.ellipse(-6, 0, 9.6, 3.4, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#1d2733';
  ctx.beginPath();
  ctx.ellipse(1.5, 0, 3.4, 5.6, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function shade(hex, amount) {
  const n = parseInt(hex.slice(1), 16);
  const r = clamp((n >> 16) + amount, 0, 255);
  const g = clamp(((n >> 8) & 0xff) + amount, 0, 255);
  const b = clamp((n & 0xff) + amount, 0, 255);
  return `rgb(${r},${g},${b})`;
}

function drawKartInWorld(kart) {
  ctx.save();
  ctx.translate(kart.x, kart.y);
  // Bubble shield dome.
  if (kart.shield > 0) {
    const pulse = 1 + Math.sin(G.time * 6) * 0.05;
    ctx.save();
    ctx.scale(pulse, pulse);
    const dome = ctx.createRadialGradient(-12, -14, 6, 0, 0, 46);
    dome.addColorStop(0, 'rgba(255,255,255,0.5)');
    dome.addColorStop(0.55, 'rgba(129,212,250,0.22)');
    dome.addColorStop(1, 'rgba(79,195,247,0.42)');
    ctx.fillStyle = dome;
    ctx.beginPath();
    ctx.arc(0, 0, 45, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(225,245,254,0.9)';
    ctx.lineWidth = 2.4;
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.beginPath();
    ctx.ellipse(-16, -20, 11, 6, -0.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  // Guiding lantern glow.
  if (kart.lantern > 0) {
    const glow = ctx.createRadialGradient(0, 0, 8, 0, 0, 74);
    glow.addColorStop(0, 'rgba(255,193,7,0.5)');
    glow.addColorStop(1, 'rgba(255,193,7,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 0, 74, 0, Math.PI * 2);
    ctx.fill();
  }
  const bob = Math.abs(kart.speed) > 30 ? Math.sin(G.time * 22 + kart.bobPhase) * 0.7 : 0;
  ctx.translate(0, bob);
  ctx.rotate(kart.angle);
  drawKartShape(kart.racer, kart.steerVis, kart.wheelSpin);
  ctx.restore();

  // Ink splats clinging to an inked kart.
  if (kart.ink > 0) {
    ctx.save();
    ctx.translate(kart.x, kart.y);
    ctx.fillStyle = 'rgba(49,27,146,0.75)';
    for (const [ox, oy, r] of [[-10, -8, 11], [8, 6, 13], [14, -10, 8], [-16, 9, 8]]) {
      ctx.beginPath();
      ctx.arc(ox, oy, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
  // Name plate: the player always, rivals when close to the camera centre.
  const distToCam = Math.hypot(kart.x - G.camera.x, kart.y - G.camera.y);
  if (kart.isPlayer || distToCam < 560) {
    ctx.save();
    ctx.translate(kart.x, kart.y - 42);
    const label = kart.isPlayer ? `▼ YOU · ${kart.racer.name}` : kart.racer.name;
    ctx.font = '800 14px system-ui, sans-serif';
    const w = ctx.measureText(label).width + 18;
    ctx.fillStyle = kart.isPlayer ? 'rgba(255,210,63,0.94)' : 'rgba(20,26,34,0.72)';
    roundRect(ctx, -w / 2, -13, w, 24, 12);
    ctx.fill();
    ctx.fillStyle = kart.isPlayer ? '#3e2723' : '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 0, 0);
    ctx.restore();
  }
}

// --------------------------------------------------------------------- HUD
function panel(x, y, w, h, alpha = 0.78) {
  ctx.save();
  ctx.fillStyle = `rgba(17,24,34,${alpha})`;
  roundRect(ctx, x, y, w, h, 14);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.20)';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.restore();
}

function drawHUD() {
  const p = G.player;
  if (!p) return;
  // Top-left: position + lap, the two numbers that matter most.
  panel(18, 16, 238, 104);
  ctx.save();
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffd23f';
  ctx.font = '900 52px system-ui, sans-serif';
  ctx.textAlign = 'left';
  const posScale = p.positionFlash > 0 ? 1 + Math.sin(p.positionFlash * 9) * 0.08 : 1;
  ctx.save();
  ctx.translate(36, 58);
  ctx.scale(posScale, posScale);
  ctx.fillText(ORDINALS[p.position - 1], 0, 0);
  ctx.restore();
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.font = '700 17px system-ui, sans-serif';
  ctx.fillText(`of ${FIELD_SIZE}`, 132, 66);
  ctx.fillStyle = '#ffffff';
  ctx.font = '900 27px system-ui, sans-serif';
  ctx.fillText(`LAP ${p.lap}/${LAPS}`, 36, 102);
  // Lap progress pips.
  for (let i = 0; i < LAPS; i++) {
    ctx.fillStyle = i < p.lap - 1 ? '#69f0ae' : i === p.lap - 1 ? '#ffd23f' : 'rgba(255,255,255,0.28)';
    ctx.beginPath();
    ctx.arc(178 + i * 24, 102, 8, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // Top-centre: race clock, last/best lap, track name.
  panel(VIEW_W / 2 - 168, 16, 336, 74);
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.font = '900 34px ui-monospace, monospace';
  ctx.fillText(fmtTime(G.raceTime), VIEW_W / 2, 42);
  ctx.fillStyle = 'rgba(255,255,255,0.8)';
  ctx.font = '700 15px system-ui, sans-serif';
  const lapInfo = p.bestLap ? `Best lap ${fmtTime(p.bestLap)}` : `${G.track.def.name} · ${G.difficulty.name}`;
  ctx.fillText(lapInfo, VIEW_W / 2, 72);
  ctx.restore();

  drawMinimap(VIEW_W - 236, 16, 218, 158);
  drawStandings(18, 134);
  drawItemSlot(18, VIEW_H - 138);
  drawSpeedometer(VIEW_W - 150, VIEW_H - 118, 104);

  // Coins under the item slot.
  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffd23f';
  ctx.font = '900 24px system-ui, sans-serif';
  ctx.fillText(`★ ${p.coins}`, 132, VIEW_H - 104);
  ctx.fillStyle = 'rgba(255,255,255,0.8)';
  ctx.font = '700 14px system-ui, sans-serif';
  ctx.fillText('coins = speed', 132, VIEW_H - 78);
  ctx.restore();

  // Commentary ticker along the bottom.
  if (G.screen === 'race') {
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'italic 700 17px system-ui, sans-serif';
    const w = ctx.measureText(G.commentary).width + 44;
    ctx.fillStyle = 'rgba(17,24,34,0.62)';
    roundRect(ctx, VIEW_W / 2 - w / 2, VIEW_H - 44, w, 32, 16);
    ctx.fill();
    ctx.fillStyle = '#ffe9b8';
    ctx.fillText(`🎙 ${G.commentary}`, VIEW_W / 2, VIEW_H - 27);
    ctx.restore();
  }

  // Wrong-way warning.
  if (p.wrongWay && G.screen === 'race') {
    ctx.save();
    const blink = Math.sin(G.time * 9) > -0.25;
    if (blink) {
      ctx.fillStyle = 'rgba(198,40,40,0.92)';
      roundRect(ctx, VIEW_W / 2 - 150, 112, 300, 54, 14);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = '900 31px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('⚠ WRONG WAY!', VIEW_W / 2, 140);
    }
    ctx.restore();
  }

  // Toast + centre banner.
  if (G.toast && G.time < G.toast.until) {
    ctx.save();
    ctx.font = '800 19px system-ui, sans-serif';
    const w = ctx.measureText(G.toast.text).width + 48;
    ctx.fillStyle = 'rgba(17,24,34,0.86)';
    roundRect(ctx, VIEW_W / 2 - w / 2, 182, w, 40, 20);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,210,63,0.7)';
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(G.toast.text, VIEW_W / 2, 203);
    ctx.restore();
  }
  if (G.banner && G.time < G.banner.until) {
    const remain = G.banner.until - G.time;
    const alpha = clamp(remain / 0.5, 0, 1);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '900 76px system-ui, sans-serif';
    ctx.lineWidth = 12;
    ctx.strokeStyle = 'rgba(20,22,26,0.88)';
    ctx.strokeText(G.banner.text, VIEW_W / 2, 268);
    const grad = ctx.createLinearGradient(0, 230, 0, 308);
    grad.addColorStop(0, '#fff59d');
    grad.addColorStop(1, '#ffb300');
    ctx.fillStyle = grad;
    ctx.fillText(G.banner.text, VIEW_W / 2, 268);
    if (G.banner.sub) {
      ctx.font = '800 24px system-ui, sans-serif';
      ctx.lineWidth = 7;
      ctx.strokeText(G.banner.sub, VIEW_W / 2, 322);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(G.banner.sub, VIEW_W / 2, 322);
    }
    ctx.restore();
  }

  // Ink on the player's visor.
  if (p.ink > 0) {
    ctx.save();
    ctx.fillStyle = `rgba(49,27,146,${clamp(p.ink / 3.2, 0, 1) * 0.5})`;
    const splats = [[180, 120, 90], [1120, 90, 110], [640, 60, 70], [90, 620, 100], [1200, 640, 90], [420, 700, 64], [900, 690, 76]];
    for (const [x, y, r] of splats) {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x + r * 0.7, y + r * 0.4, r * 0.42, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // Pause / mute corner buttons (mouse-friendly).
  addButton(VIEW_W - 236, 186, 104, 38, '⏸ Pause', () => pauseGame(), { small: true });
  addButton(VIEW_W - 122, 186, 104, 38, G.muted ? '🔇 Muted' : '🔊 Sound', () => toggleMute(), { small: true });
}

function drawMinimap(x, y, w, h) {
  panel(x, y, w, h, 0.72);
  const b = G.track.extent;
  const scale = Math.min((w - 26) / b.w, (h - 26) / b.h);
  const ox = x + w / 2 - (b.x + b.w / 2) * scale;
  const oy = y + h / 2 - (b.y + b.h / 2) * scale;
  ctx.save();
  ctx.beginPath();
  for (let i = 0; i <= SAMPLES; i += 6) {
    const p = G.track.pts[i % SAMPLES];
    const sx = ox + p.x * scale, sy = oy + p.y * scale;
    if (i === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
  }
  ctx.closePath();
  ctx.lineWidth = 9;
  ctx.strokeStyle = 'rgba(255,255,255,0.9)';
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.lineWidth = 5;
  ctx.strokeStyle = '#37474f';
  ctx.stroke();
  // Start line tick.
  const start = G.track.pts[0];
  ctx.fillStyle = '#ffd23f';
  ctx.fillRect(ox + start.x * scale - 4, oy + start.y * scale - 4, 8, 8);
  // Active crates as tiny amber dots.
  ctx.fillStyle = 'rgba(255,179,0,0.9)';
  for (const crate of G.crates) {
    if (!crate.active) continue;
    ctx.beginPath();
    ctx.arc(ox + crate.x * scale, oy + crate.y * scale, 2.6, 0, Math.PI * 2);
    ctx.fill();
  }
  for (const kart of G.karts) {
    if (kart.isPlayer) continue;
    ctx.fillStyle = kart.racer.body;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(ox + kart.x * scale, oy + kart.y * scale, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  const p = G.player;
  const pulse = 7.5 + Math.sin(G.time * 5) * 1.6;
  ctx.fillStyle = '#ffd23f';
  ctx.strokeStyle = '#3e2723';
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.arc(ox + p.x * scale, oy + p.y * scale, pulse, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawStandings(x, y) {
  const sorted = [...G.karts].sort((a, b) => a.position - b.position);
  panel(x, y, 196, 30 + sorted.length * 25, 0.66);
  ctx.save();
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.font = '900 14px system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('STANDINGS', x + 14, y + 17);
  sorted.forEach((kart, i) => {
    const rowY = y + 42 + i * 25;
    if (kart.isPlayer) {
      ctx.fillStyle = 'rgba(255,210,63,0.28)';
      roundRect(ctx, x + 7, rowY - 11, 182, 22, 7);
      ctx.fill();
    }
    ctx.fillStyle = kart.racer.body;
    ctx.beginPath();
    ctx.arc(x + 22, rowY, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = kart.isPlayer ? '900 15px system-ui, sans-serif' : '700 15px system-ui, sans-serif';
    ctx.fillText(`${i + 1}. ${kart.racer.name}`, x + 38, rowY);
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.font = '700 13px system-ui, sans-serif';
    const gap = kart.isPlayer ? 'YOU' : kart.finished ? 'FIN' : `L${kart.lap}`;
    ctx.fillText(gap, x + 182, rowY);
    ctx.textAlign = 'left';
  });
  ctx.restore();
}

function drawItemSlot(x, y) {
  const p = G.player;
  panel(x, y, 104, 104, 0.8);
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (p.item) {
    const item = ITEMS[p.item];
    const pulse = 1 + Math.sin(G.time * 5) * 0.05;
    ctx.save();
    ctx.translate(x + 52, y + 44);
    ctx.scale(pulse, pulse);
    const glow = ctx.createRadialGradient(0, 0, 4, 0, 0, 44);
    glow.addColorStop(0, item.colour);
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.globalAlpha = 0.55;
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 0, 44, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.font = '52px system-ui, sans-serif';
    ctx.fillText(item.glyph, 0, 2);
    ctx.restore();
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 14.5px system-ui, sans-serif';
    ctx.fillText(item.name, x + 52, y + 84);
  } else {
    ctx.globalAlpha = 0.5;
    ctx.font = '44px system-ui, sans-serif';
    ctx.fillText('🏮', x + 52, y + 42);
    ctx.globalAlpha = 1;
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.font = '800 13.5px system-ui, sans-serif';
    ctx.fillText('NO ITEM', x + 52, y + 80);
    ctx.font = '700 11.5px system-ui, sans-serif';
    ctx.fillText('hit a crate!', x + 52, y + 95);
  }
  if (p.shield > 0 || p.magnet > 0 || p.lantern > 0) {
    const active = [p.shield > 0 ? '🫧' : '', p.magnet > 0 ? '🧲' : '', p.lantern > 0 ? '🏮' : ''].join(' ');
    ctx.font = '19px system-ui, sans-serif';
    ctx.fillText(active, x + 52, y - 16);
  }
  ctx.restore();
}

function drawSpeedometer(cx, cy, r) {
  const p = G.player;
  const kmh = Math.round(Math.abs(p.speed) * 0.34);
  ctx.save();
  ctx.fillStyle = 'rgba(17,24,34,0.78)';
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.72, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.2)';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  const startA = Math.PI * 0.78;
  const sweep = Math.PI * 1.44;
  const frac = clamp(Math.abs(p.speed) / 640, 0, 1);
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = 11;
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.55, startA, startA + sweep);
  ctx.stroke();
  const grad = ctx.createLinearGradient(cx - r, cy, cx + r, cy);
  grad.addColorStop(0, '#69f0ae');
  grad.addColorStop(0.6, '#ffd23f');
  grad.addColorStop(1, '#ff5252');
  ctx.strokeStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.55, startA, startA + sweep * frac);
  ctx.stroke();
  // Needle.
  const na = startA + sweep * frac;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(na) * r * 0.47, cy + Math.sin(na) * r * 0.47);
  ctx.stroke();
  ctx.fillStyle = '#ffd23f';
  ctx.beginPath();
  ctx.arc(cx, cy, 6, 0, Math.PI * 2);
  ctx.fill();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.font = '900 34px system-ui, sans-serif';
  ctx.fillText(String(kmh), cx, cy + r * 0.34);
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.font = '800 13px system-ui, sans-serif';
  ctx.fillText(p.boost > 0 ? 'BOOST! km/h' : 'km/h', cx, cy + r * 0.55);
  ctx.restore();
}

// ------------------------------------------------------------------- menus
function addButton(x, y, w, h, label, action, opts = {}) {
  const hover = G.mouse.x >= x && G.mouse.x <= x + w && G.mouse.y >= y && G.mouse.y <= y + h;
  G.buttons.push({ x, y, w, h, action });
  ctx.save();
  const grad = ctx.createLinearGradient(0, y, 0, y + h);
  if (opts.primary) {
    grad.addColorStop(0, hover ? '#ffe082' : '#ffd23f');
    grad.addColorStop(1, hover ? '#ffb300' : '#fb8c00');
  } else if (opts.selected) {
    grad.addColorStop(0, '#4fc3f7');
    grad.addColorStop(1, '#1d7fd1');
  } else {
    grad.addColorStop(0, hover ? 'rgba(52,71,94,0.95)' : 'rgba(30,42,58,0.92)');
    grad.addColorStop(1, hover ? 'rgba(38,54,74,0.95)' : 'rgba(20,30,44,0.92)');
  }
  ctx.fillStyle = grad;
  roundRect(ctx, x, y, w, h, opts.small ? 10 : 14);
  ctx.fill();
  ctx.strokeStyle = hover ? 'rgba(255,255,255,0.9)' : 'rgba(255,255,255,0.35)';
  ctx.lineWidth = hover ? 2.6 : 1.6;
  ctx.stroke();
  ctx.fillStyle = opts.primary ? '#3e2723' : '#ffffff';
  ctx.font = `${opts.small ? '800 16px' : '900 22px'} system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x + w / 2, y + h / 2 + 1);
  ctx.restore();
  return hover;
}

function menuBackdrop(dim = 0.42) {
  drawWorld();
  ctx.save();
  const grad = ctx.createLinearGradient(0, 0, 0, VIEW_H);
  grad.addColorStop(0, `rgba(24,14,48,${dim})`);
  grad.addColorStop(0.6, `rgba(24,14,48,${dim * 0.55})`);
  grad.addColorStop(1, `rgba(24,14,48,${dim + 0.18})`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  ctx.restore();
}

function drawTitle() {
  menuBackdrop(0.34);
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  // Lantern string across the top.
  for (let i = 0; i < 15; i++) {
    const x = 70 + i * 81;
    const y = 44 + Math.sin(i * 1.3 + G.time * 0.8) * 7;
    const colours = G.track.def.theme.banner;
    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, y - 15);
    ctx.stroke();
    const glow = ctx.createRadialGradient(x, y, 2, x, y, 30);
    glow.addColorStop(0, 'rgba(255,214,120,0.8)');
    glow.addColorStop(1, 'rgba(255,214,120,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(x, y, 30, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = colours[i % colours.length];
    ctx.beginPath();
    ctx.ellipse(x, y, 14, 18, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.3)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }
  ctx.font = '900 30px system-ui, sans-serif';
  ctx.fillStyle = '#ffe9b8';
  ctx.fillText('🏮  THE FESTIVAL OF SPEED  🏮', VIEW_W / 2, 118);
  ctx.font = '900 92px system-ui, sans-serif';
  ctx.lineWidth = 15;
  ctx.strokeStyle = 'rgba(24,14,48,0.9)';
  ctx.strokeText('LANTERN DRIFT', VIEW_W / 2, 188);
  const titleGrad = ctx.createLinearGradient(0, 142, 0, 238);
  titleGrad.addColorStop(0, '#fff59d');
  titleGrad.addColorStop(0.55, '#ffd23f');
  titleGrad.addColorStop(1, '#ff7043');
  ctx.fillStyle = titleGrad;
  ctx.fillText('LANTERN DRIFT', VIEW_W / 2, 188);
  ctx.font = '900 54px system-ui, sans-serif';
  ctx.lineWidth = 10;
  ctx.strokeText('GRAND PRIX', VIEW_W / 2, 262);
  ctx.fillStyle = '#ffffff';
  ctx.fillText('GRAND PRIX', VIEW_W / 2, 262);
  ctx.font = 'italic 700 22px system-ui, sans-serif';
  ctx.fillStyle = '#ffe9b8';
  ctx.fillText(GAME_SUBTITLE, VIEW_W / 2, 312);
  ctx.restore();

  addButton(VIEW_W / 2 - 190, 352, 380, 66, '🏁  START RACE', () => { G.screen = 'karts'; sound.click(); }, { primary: true });
  addButton(VIEW_W / 2 - 190, 434, 182, 54, '📖 How to Play', () => { G.screen = 'howto'; sound.click(); });
  addButton(VIEW_W / 2 + 8, 434, 182, 54, G.muted ? '🔇 Sound Off' : '🔊 Sound On', () => toggleMute());

  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const kart = playableRacers()[G.kartIndex];
  ctx.font = '800 19px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.94)';
  ctx.fillText(`Your kart: ${kart.name}  ·  Circuit: ${G.track.def.name}  ·  ${G.difficulty.name}  ·  ${LAPS} laps, ${FIELD_SIZE} karts`, VIEW_W / 2, 532);
  const tip = TIPS[Math.floor(G.time / 6) % TIPS.length];
  ctx.font = 'italic 700 17px system-ui, sans-serif';
  ctx.fillStyle = '#ffe9b8';
  ctx.fillText(`💡 ${tip}`, VIEW_W / 2, 568);
  ctx.font = '700 15px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.72)';
  ctx.fillText('WASD / arrows drive · SHIFT drift · SPACE or click uses item · P pause · M mute', VIEW_W / 2, 676);
  ctx.restore();
}

function drawHowTo() {
  menuBackdrop(0.55);
  panel(150, 52, 980, 616, 0.9);
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 44px system-ui, sans-serif';
  ctx.fillStyle = '#ffd23f';
  ctx.fillText('HOW TO PLAY', VIEW_W / 2, 102);
  ctx.font = '700 19px system-ui, sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.fillText(`Finish ${LAPS} laps before seven rivals. Hit lantern crates for items, grab coins for speed, drift the corners.`, VIEW_W / 2, 142);
  ctx.restore();

  // Controls table, left column.
  ctx.save();
  ctx.textBaseline = 'middle';
  let y = 196;
  ctx.font = '900 22px system-ui, sans-serif';
  ctx.fillStyle = '#4fc3f7';
  ctx.textAlign = 'left';
  ctx.fillText('CONTROLS', 210, y);
  y += 36;
  for (const [key, action] of CONTROLS_HELP) {
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    roundRect(ctx, 210, y - 15, 196, 30, 8);
    ctx.fill();
    ctx.fillStyle = '#ffd23f';
    ctx.font = '900 16.5px ui-monospace, monospace';
    ctx.fillText(key, 224, y);
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 17px system-ui, sans-serif';
    ctx.fillText(action, 424, y);
    y += 38;
  }
  ctx.font = 'italic 700 16px system-ui, sans-serif';
  ctx.fillStyle = '#ffe9b8';
  ctx.fillText('Drift: hold SHIFT + steer, release for boost.', 210, y + 8);
  ctx.fillText('Off-track grass and sand slow you right down.', 210, y + 36);
  ctx.restore();

  // Items, right column.
  ctx.save();
  ctx.textBaseline = 'middle';
  let iy = 196;
  ctx.font = '900 22px system-ui, sans-serif';
  ctx.fillStyle = '#ffab91';
  ctx.textAlign = 'left';
  ctx.fillText('ITEMS FROM LANTERN CRATES', 700, iy);
  iy += 40;
  for (const id of ITEM_IDS) {
    const item = ITEMS[id];
    ctx.font = '30px system-ui, sans-serif';
    ctx.fillText(item.glyph, 700, iy);
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 17.5px system-ui, sans-serif';
    ctx.fillText(item.name, 744, iy - 11);
    ctx.fillStyle = 'rgba(255,255,255,0.78)';
    ctx.font = '600 14.5px system-ui, sans-serif';
    wrapText(item.blurb, 744, iy + 12, 340, 18);
    iy += 62;
  }
  ctx.restore();

  addButton(VIEW_W / 2 - 130, 596, 260, 54, '← Back', () => { G.screen = 'title'; sound.click(); }, { primary: true });
}

function wrapText(text, x, y, maxWidth, lineHeight) {
  const words = text.split(' ');
  let line = '';
  let yy = y;
  for (const word of words) {
    const trial = line ? `${line} ${word}` : word;
    if (ctx.measureText(trial).width > maxWidth && line) {
      ctx.fillText(line, x, yy);
      line = word;
      yy += lineHeight;
    } else line = trial;
  }
  if (line) ctx.fillText(line, x, yy);
  return yy;
}

function statBar(x, y, w, label, value, colour) {
  ctx.save();
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = '800 13px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.fillText(label, x, y);
  ctx.fillStyle = 'rgba(255,255,255,0.16)';
  roundRect(ctx, x + 58, y - 6, w, 12, 6);
  ctx.fill();
  ctx.fillStyle = colour;
  roundRect(ctx, x + 58, y - 6, w * (value / 10), 12, 6);
  ctx.fill();
  ctx.restore();
}

function drawKartSelect() {
  menuBackdrop(0.52);
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 46px system-ui, sans-serif';
  ctx.fillStyle = '#ffd23f';
  ctx.fillText('CHOOSE YOUR KART', VIEW_W / 2, 64);
  ctx.font = '700 18px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  ctx.fillText('Four festival machines. The other four racers are already warming up their engines…', VIEW_W / 2, 104);
  ctx.restore();

  const racers = playableRacers();
  const cardW = 284, cardH = 442, gap = 18;
  const totalW = racers.length * cardW + (racers.length - 1) * gap;
  const startX = (VIEW_W - totalW) / 2;
  racers.forEach((racer, i) => {
    const x = startX + i * (cardW + gap);
    const y = 140;
    const selected = i === G.kartIndex;
    const hover = G.mouse.x >= x && G.mouse.x <= x + cardW && G.mouse.y >= y && G.mouse.y <= y + cardH;
    G.buttons.push({ x, y, w: cardW, h: cardH, action: () => { G.kartIndex = i; sound.click(); } });
    ctx.save();
    ctx.fillStyle = selected ? 'rgba(38,52,74,0.96)' : 'rgba(20,30,44,0.9)';
    roundRect(ctx, x, y, cardW, cardH, 18);
    ctx.fill();
    ctx.strokeStyle = selected ? '#ffd23f' : hover ? 'rgba(255,255,255,0.75)' : 'rgba(255,255,255,0.25)';
    ctx.lineWidth = selected ? 4 : 2;
    ctx.stroke();
    // Kart portrait on a chequered plinth.
    ctx.save();
    ctx.beginPath();
    roundRect(ctx, x + 14, y + 14, cardW - 28, 132, 12);
    ctx.clip();
    for (let r = 0; r < 6; r++) {
      for (let c = 0; c < 12; c++) {
        ctx.fillStyle = (r + c) % 2 ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.05)';
        ctx.fillRect(x + 14 + c * 22, y + 14 + r * 22, 22, 22);
      }
    }
    const glow = ctx.createRadialGradient(x + cardW / 2, y + 80, 6, x + cardW / 2, y + 80, 110);
    glow.addColorStop(0, racer.body);
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = glow;
    ctx.fillRect(x + 14, y + 14, cardW - 28, 132);
    ctx.globalAlpha = 1;
    ctx.translate(x + cardW / 2, y + 80);
    ctx.rotate(-0.32 + (selected ? Math.sin(G.time * 2.4) * 0.05 : 0));
    drawKartShape(racer, selected ? Math.sin(G.time * 2.4) * 0.5 : 0.25, G.time * 3, { scale: 1.85 });
    ctx.restore();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 29px system-ui, sans-serif';
    ctx.fillText(`#${racer.number} ${racer.name}`, x + cardW / 2, y + 176);
    ctx.fillStyle = racer.trim;
    ctx.font = '800 16px system-ui, sans-serif';
    ctx.fillText(racer.driver, x + cardW / 2, y + 204);
    const st = racer.stats;
    statBar(x + 26, y + 238, 150, 'SPEED', st.speed, '#ff7043');
    statBar(x + 26, y + 264, 150, 'ACCEL', st.accel, '#ffd23f');
    statBar(x + 26, y + 290, 150, 'GRIP', st.grip, '#69f0ae');
    statBar(x + 26, y + 316, 150, 'DRIFT', st.drift, '#4fc3f7');
    statBar(x + 26, y + 342, 150, 'WEIGHT', st.weight, '#ba68c8');
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(255,255,255,0.82)';
    ctx.font = '600 14px system-ui, sans-serif';
    wrapText(racer.blurb, x + 22, y + 374, cardW - 44, 18);
    if (selected) {
      ctx.textAlign = 'center';
      ctx.fillStyle = '#ffd23f';
      ctx.font = '900 17px system-ui, sans-serif';
      ctx.fillText('★ SELECTED ★', x + cardW / 2, y + cardH - 18);
    }
    ctx.restore();
  });

  addButton(90, 616, 200, 56, '← Title', () => { G.screen = 'title'; sound.click(); });
  addButton(VIEW_W - 390, 616, 300, 56, 'Choose Circuit →', () => { G.screen = 'tracks'; sound.click(); }, { primary: true });
}

const previewCache = new Map();
function drawTrackPreview(trackDef, x, y, w, h) {
  if (!previewCache.has(trackDef.id)) previewCache.set(trackDef.id, buildTrack(trackDef));
  const track = previewCache.get(trackDef.id);
  const b = track.extent;
  const scale = Math.min((w - 30) / b.w, (h - 30) / b.h);
  const ox = x + w / 2 - (b.x + b.w / 2) * scale;
  const oy = y + h / 2 - (b.y + b.h / 2) * scale;
  ctx.save();
  const grad = ctx.createLinearGradient(x, y, x, y + h);
  grad.addColorStop(0, trackDef.theme.groundA);
  grad.addColorStop(1, trackDef.theme.groundB);
  ctx.fillStyle = grad;
  roundRect(ctx, x, y, w, h, 12);
  ctx.fill();
  ctx.beginPath();
  roundRect(ctx, x, y, w, h, 12);
  ctx.clip();
  ctx.beginPath();
  for (let i = 0; i <= SAMPLES; i += 5) {
    const p = track.pts[i % SAMPLES];
    const sx = ox + p.x * scale, sy = oy + p.y * scale;
    if (i === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
  }
  ctx.closePath();
  ctx.lineJoin = 'round';
  ctx.lineWidth = 17;
  ctx.strokeStyle = trackDef.theme.kerbA;
  ctx.stroke();
  ctx.lineWidth = 13;
  ctx.strokeStyle = trackDef.theme.asphalt;
  ctx.stroke();
  ctx.lineWidth = 2;
  ctx.setLineDash([7, 8]);
  ctx.strokeStyle = 'rgba(255,235,160,0.8)';
  ctx.stroke();
  ctx.setLineDash([]);
  const start = track.pts[0];
  ctx.fillStyle = '#ffd23f';
  ctx.strokeStyle = '#3e2723';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(ox + start.x * scale, oy + start.y * scale, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawTrackSelect() {
  menuBackdrop(0.52);
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 46px system-ui, sans-serif';
  ctx.fillStyle = '#ffd23f';
  ctx.fillText('CHOOSE YOUR CIRCUIT', VIEW_W / 2, 58);
  ctx.restore();

  const cardW = 384, cardH = 372, gap = 20;
  const totalW = TRACKS.length * cardW + (TRACKS.length - 1) * gap;
  const startX = (VIEW_W - totalW) / 2;
  TRACKS.forEach((def, i) => {
    const x = startX + i * (cardW + gap);
    const y = 96;
    const selected = i === G.trackIndex;
    const hover = G.mouse.x >= x && G.mouse.x <= x + cardW && G.mouse.y >= y && G.mouse.y <= y + cardH;
    G.buttons.push({
      x, y, w: cardW, h: cardH,
      action: () => { if (G.trackIndex !== i) { loadTrack(i); setupRace(); } sound.click(); },
    });
    ctx.save();
    ctx.fillStyle = selected ? 'rgba(38,52,74,0.96)' : 'rgba(20,30,44,0.9)';
    roundRect(ctx, x, y, cardW, cardH, 18);
    ctx.fill();
    ctx.strokeStyle = selected ? '#ffd23f' : hover ? 'rgba(255,255,255,0.75)' : 'rgba(255,255,255,0.25)';
    ctx.lineWidth = selected ? 4 : 2;
    ctx.stroke();
    drawTrackPreview(def, x + 16, y + 16, cardW - 32, 196);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 30px system-ui, sans-serif';
    ctx.fillText(def.name, x + cardW / 2, y + 242);
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.font = '600 15.5px system-ui, sans-serif';
    wrapTextCentered(def.tagline, x + cardW / 2, y + 272, cardW - 48, 20);
    ctx.fillStyle = '#ffe9b8';
    ctx.font = '700 14.5px system-ui, sans-serif';
    def.notes.forEach((note, n) => ctx.fillText(`• ${note}`, x + cardW / 2, y + 312 + n * 21));
    ctx.restore();
  });

  // Difficulty row.
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 20px system-ui, sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.fillText('DIFFICULTY', VIEW_W / 2, 508);
  ctx.restore();
  DIFFICULTIES.forEach((diff, i) => {
    const x = VIEW_W / 2 - 330 + i * 224;
    addButton(x, 532, 208, 52, diff.name, () => { G.difficulty = diff; sound.click(); }, { selected: G.difficulty.id === diff.id });
  });
  ctx.save();
  ctx.textAlign = 'center';
  ctx.font = 'italic 700 16px system-ui, sans-serif';
  ctx.fillStyle = '#ffe9b8';
  ctx.fillText(G.difficulty.blurb, VIEW_W / 2, 606);
  ctx.restore();

  addButton(90, 632, 200, 56, '← Karts', () => { G.screen = 'karts'; sound.click(); });
  addButton(VIEW_W - 420, 632, 330, 56, '🏁  TO THE GRID!', () => { sound.click(); startCountdown(); }, { primary: true });
}

function wrapTextCentered(text, cx, y, maxWidth, lineHeight) {
  const words = text.split(' ');
  let line = '';
  let yy = y;
  for (const word of words) {
    const trial = line ? `${line} ${word}` : word;
    if (ctx.measureText(trial).width > maxWidth && line) {
      ctx.fillText(line, cx, yy);
      line = word;
      yy += lineHeight;
    } else line = trial;
  }
  if (line) ctx.fillText(line, cx, yy);
}

function drawCountdown() {
  drawWorld();
  drawHUD();
  const shown = Math.ceil(G.countdown - 0.9);
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  // Start lights.
  const lights = G.countdown > 2.9 ? 1 : G.countdown > 1.9 ? 2 : 3;
  panel(VIEW_W / 2 - 118, 108, 236, 64, 0.88);
  for (let i = 0; i < 3; i++) {
    ctx.fillStyle = i < lights ? (lights === 3 ? '#69f0ae' : '#ff5252') : 'rgba(255,255,255,0.22)';
    ctx.beginPath();
    ctx.arc(VIEW_W / 2 - 62 + i * 62, 140, 21, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.4)';
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }
  const label = shown >= 1 ? String(shown) : 'GO!';
  const frac = 1 - ((G.countdown - 0.9) % 1);
  const scale = 1 + frac * 0.25;
  ctx.translate(VIEW_W / 2, 252);
  ctx.scale(scale, scale);
  ctx.font = '900 132px system-ui, sans-serif';
  ctx.lineWidth = 18;
  ctx.strokeStyle = 'rgba(20,22,26,0.9)';
  ctx.strokeText(label, 0, 0);
  ctx.fillStyle = label === 'GO!' ? '#69f0ae' : '#ffd23f';
  ctx.fillText(label, 0, 0);
  ctx.restore();
  ctx.save();
  ctx.textAlign = 'center';
  ctx.font = '800 22px system-ui, sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.lineWidth = 6;
  ctx.strokeStyle = 'rgba(20,22,26,0.85)';
  const hint = `${G.track.def.name} · ${LAPS} laps · Hold W to rev, release nothing — just GO on green!`;
  ctx.strokeText(hint, VIEW_W / 2, 430);
  ctx.fillText(hint, VIEW_W / 2, 430);
  ctx.restore();
}

function drawPaused() {
  drawWorld();
  drawHUD();
  ctx.save();
  ctx.fillStyle = 'rgba(16,20,32,0.62)';
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  ctx.restore();
  panel(VIEW_W / 2 - 230, 150, 460, 420, 0.94);
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 48px system-ui, sans-serif';
  ctx.fillStyle = '#ffd23f';
  ctx.fillText('⏸ PAUSED', VIEW_W / 2, 216);
  ctx.font = '700 18px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  ctx.fillText(`${G.track.def.name} · Lap ${G.player.lap}/${LAPS} · ${ORDINALS[G.player.position - 1]} of ${FIELD_SIZE}`, VIEW_W / 2, 262);
  ctx.restore();
  addButton(VIEW_W / 2 - 160, 300, 320, 58, '▶ Resume Race', () => resumeGame(), { primary: true });
  addButton(VIEW_W / 2 - 160, 372, 320, 54, '↻ Restart Race', () => { sound.click(); startCountdown(); });
  addButton(VIEW_W / 2 - 160, 440, 154, 54, G.muted ? '🔇 Muted' : '🔊 Sound', () => toggleMute());
  addButton(VIEW_W / 2 + 6, 440, 154, 54, '🏠 Title', () => { sound.click(); toTitle(); });
}

function drawFinish() {
  drawWorld();
  ctx.save();
  ctx.fillStyle = 'rgba(16,14,36,0.45)';
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  ctx.restore();
  const place = G.results.findIndex((r) => r.kart.isPlayer) + 1;
  panel(190, 40, 900, 640, 0.93);
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 52px system-ui, sans-serif';
  ctx.fillStyle = place === 1 ? '#ffd23f' : '#ffffff';
  ctx.fillText(place === 1 ? '🏆 CHAMPION! 🏆' : `${ORDINALS[place - 1]} PLACE`, VIEW_W / 2, 96);
  ctx.font = '800 20px system-ui, sans-serif';
  ctx.fillStyle = '#ffe9b8';
  ctx.fillText(`${G.track.def.name} · ${G.difficulty.name} · Your time ${fmtTime(G.player.finishTime)} · Best lap ${fmtTime(G.player.bestLap)}`, VIEW_W / 2, 138);
  ctx.restore();

  // Podium: 2nd, 1st, 3rd blocks with the karts parked on top.
  const podium = [G.results[1], G.results[0], G.results[2]];
  const heights = [86, 128, 64];
  const labels = ['2', '1', '3'];
  podium.forEach((entry, i) => {
    if (!entry) return;
    const x = VIEW_W / 2 - 300 + i * 205;
    const baseY = 420;
    const h = heights[i];
    ctx.save();
    const grad = ctx.createLinearGradient(0, baseY - h, 0, baseY);
    grad.addColorStop(0, i === 1 ? '#ffe082' : '#eceff1');
    grad.addColorStop(1, i === 1 ? '#ffb300' : '#90a4ae');
    ctx.fillStyle = grad;
    roundRect(ctx, x, baseY - h, 190, h, 10);
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.3)';
    ctx.stroke();
    ctx.fillStyle = 'rgba(38,50,56,0.85)';
    ctx.font = '900 54px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(labels[i], x + 95, baseY - h / 2 + 4);
    ctx.translate(x + 95, baseY - h - 34);
    ctx.rotate(-0.18);
    drawKartShape(entry.kart.racer, 0.3, G.time * 2, { scale: 1.5 });
    ctx.restore();
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = entry.kart.isPlayer ? '#ffd23f' : '#ffffff';
    ctx.font = '900 20px system-ui, sans-serif';
    ctx.fillText(`${entry.kart.racer.name}${entry.kart.isPlayer ? ' (YOU)' : ''}`, x + 95, baseY + 24);
    ctx.fillStyle = 'rgba(255,255,255,0.8)';
    ctx.font = '700 16px ui-monospace, monospace';
    ctx.fillText(fmtTime(entry.time), x + 95, baseY + 48);
    ctx.restore();
  });

  // Full classification, 4th..8th, plus race stats.
  ctx.save();
  ctx.textBaseline = 'middle';
  let y = 516;
  ctx.font = '800 16.5px system-ui, sans-serif';
  G.results.slice(3).forEach((entry, i) => {
    const x = 300 + (i % 3) * 250;
    const rowY = y + Math.floor(i / 3) * 30;
    ctx.fillStyle = entry.kart.racer.body;
    ctx.beginPath();
    ctx.arc(x, rowY, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = entry.kart.isPlayer ? '#ffd23f' : '#ffffff';
    ctx.textAlign = 'left';
    ctx.fillText(`${i + 4}. ${entry.kart.racer.name}${entry.kart.isPlayer ? ' (YOU)' : ''}`, x + 16, rowY);
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.font = '700 14.5px ui-monospace, monospace';
    ctx.fillText(fmtTime(entry.time), x + 140, rowY);
    ctx.font = '800 16.5px system-ui, sans-serif';
  });
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  ctx.font = '700 16px system-ui, sans-serif';
  ctx.fillText(`Coins collected ${G.stats.coinsCollected} · Items used ${G.stats.itemsUsed} · Drift boosts ${G.stats.drifts} · Top speed ${Math.round(G.stats.topSpeed * 0.34)} km/h`, VIEW_W / 2, 592);
  ctx.restore();

  addButton(VIEW_W / 2 - 340, 618, 216, 52, '↻ Race Again', () => { sound.click(); startCountdown(); }, { primary: true });
  addButton(VIEW_W / 2 - 108, 618, 216, 52, '🗺 Change Circuit', () => { sound.click(); G.screen = 'tracks'; });
  addButton(VIEW_W / 2 + 124, 618, 216, 52, '🏠 Title', () => { sound.click(); toTitle(); });
}

// ------------------------------------------------------------ screen flow
function pauseGame() {
  if (G.screen !== 'race' && G.screen !== 'countdown') return;
  G.prevScreen = G.screen;
  G.screen = 'paused';
  sound.click();
}
function resumeGame() {
  G.screen = G.prevScreen === 'countdown' ? 'countdown' : 'race';
  sound.click();
}
function toggleMute() {
  sound.unlock();
  G.muted = sound.toggleMute();
  if (!G.muted) sound.click();
}
function toTitle() {
  setupRace();
  G.screen = 'title';
  frameTitleCamera();
}
function frameTitleCamera() {
  const p = pointAt(G.track, -40, 0);
  G.camera.x = p.x;
  G.camera.y = p.y;
  G.camera.zoom = 0.66;
}

function render() {
  G.buttons = [];
  switch (G.screen) {
    case 'title': drawTitle(); break;
    case 'howto': drawHowTo(); break;
    case 'karts': drawKartSelect(); break;
    case 'tracks': drawTrackSelect(); break;
    case 'countdown': drawCountdown(); break;
    case 'race': drawWorld(); drawHUD(); break;
    case 'paused': drawPaused(); break;
    case 'finish': drawFinish(); break;
    default: drawTitle();
  }
}

// ------------------------------------------------------------------- input
function fitCanvas() {
  const scale = Math.min(window.innerWidth / VIEW_W, window.innerHeight / VIEW_H);
  canvas.style.width = `${Math.floor(VIEW_W * scale)}px`;
  canvas.style.height = `${Math.floor(VIEW_H * scale)}px`;
}
window.addEventListener('resize', fitCanvas);
fitCanvas();

function mousePos(event) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: (event.clientX - rect.left) / rect.width * VIEW_W,
    y: (event.clientY - rect.top) / rect.height * VIEW_H,
  };
}
canvas.addEventListener('mousemove', (event) => {
  const pos = mousePos(event);
  G.mouse.x = pos.x;
  G.mouse.y = pos.y;
});
canvas.addEventListener('mousedown', (event) => {
  if (SHOT) return;
  sound.unlock();
  const pos = mousePos(event);
  G.mouse.x = pos.x;
  G.mouse.y = pos.y;
  G.mouse.down = true;
  // Buttons first (menus, pause, mute); a bare click in a race uses the item.
  for (let i = G.buttons.length - 1; i >= 0; i--) {
    const b = G.buttons[i];
    if (pos.x >= b.x && pos.x <= b.x + b.w && pos.y >= b.y && pos.y <= b.y + b.h) {
      b.action();
      return;
    }
  }
  if (G.screen === 'race') useItem(G.player);
});
window.addEventListener('mouseup', () => { G.mouse.down = false; });

window.addEventListener('keydown', (event) => {
  const key = event.key.toLowerCase();
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(key)) event.preventDefault();
  if (!SHOT) sound.unlock();
  if (event.repeat) { G.keys.add(key); return; }
  G.keys.add(key);
  if (key === 'm') toggleMute();
  if (key === 'p' || key === 'escape') {
    if (G.screen === 'paused') resumeGame();
    else pauseGame();
  }
  if ((key === ' ' || key === 'e') && G.screen === 'race') useItem(G.player);
  if (key === 'enter') {
    if (G.screen === 'title') G.screen = 'karts';
    else if (G.screen === 'karts') G.screen = 'tracks';
    else if (G.screen === 'tracks') startCountdown();
    else if (G.screen === 'finish') startCountdown();
  }
});
window.addEventListener('keyup', (event) => {
  G.keys.delete(event.key.toLowerCase());
});
window.addEventListener('blur', () => {
  G.keys.clear();
  if (G.screen === 'race') pauseGame();
});

// ------------------------------------------------------- screenshot modes
// ?shot=title|grid|race|finish (&seed=N) renders one rich, stable frame:
// the exact scenes in screenshots/. Physics is frozen, audio never starts.
function placeKart(kart, prog, lat, speed) {
  const p = pointAt(G.track, prog, lat);
  kart.x = p.x;
  kart.y = p.y;
  kart.angle = p.angle;
  kart.idx = ((Math.round(prog) % SAMPLES) + SAMPLES) % SAMPLES;
  kart.prog = prog;
  kart.lat = lat;
  kart.lap = clamp(Math.floor(prog / SAMPLES) + 1, 1, LAPS);
  kart.speed = speed;
  kart.vx = Math.cos(p.angle) * speed;
  kart.vy = Math.sin(p.angle) * speed;
}

function setupShot(name) {
  G.shotFrozen = true;
  G.time = 12.35;
  if (name === 'title' || name === 'howto' || name === 'karts' || name === 'tracks') {
    setupRace();
    G.screen = name;
    frameTitleCamera();
  } else if (name === 'grid') {
    setupRace();
    G.screen = 'countdown';
    G.countdown = 3.35; // shows the big "3" with one red light lit
    const p = pointAt(G.track, -58, 0);
    G.camera.x = p.x;
    G.camera.y = p.y;
    G.camera.zoom = 0.58;
  } else if (name === 'race') {
    setupRace();
    G.screen = 'race';
    G.raceTime = 52.42;
    const base = SAMPLES + 612; // lap 2, approaching a crate row
    const offsets = [120, 84, 44, 18, 0, -40, -80, -126];
    const lats = [-34, 30, -12, 42, -6, 26, -40, 14];
    const bySlot = [...G.karts].sort((a, b) => a.gridSlot - b.gridSlot);
    bySlot.forEach((kart, i) => {
      placeKart(kart, base + offsets[i], lats[i], 428 - i * 7);
      kart.coins = 3 + ((i * 3) % 8);
    });
    const p = G.player;
    p.item = 'pepper';
    p.coins = 8;
    p.boost = 1.4;
    p.boostPower = 1;
    p.lapTimes = [26.812];
    p.bestLap = 26.812;
    p.lapStart = 27.6;
    bySlot[2].shield = 8;
    bySlot[1].item = 'ink';
    // A soap slick waiting behind the player, boost flames and drift sparks.
    const slickPos = pointAt(G.track, base - 34, 18);
    G.slicks.push({ x: slickPos.x, y: slickPos.y, owner: bySlot[3], age: 3, life: 22 });
    // A coin arc sweeping through the corner ahead of the player.
    for (let i = 0; i < 5; i++) {
      const coinPos = pointAt(G.track, base + 26 + i * 9, -38 + Math.sin(i / 4 * Math.PI) * 30);
      G.coins[i].x = coinPos.x;
      G.coins[i].y = coinPos.y;
      G.coins[i].active = true;
    }
    for (const kart of bySlot) {
      for (let i = 0; i < 9; i++) {
        G.particles.push({
          x: kart.x - Math.cos(kart.angle) * (28 + i * 7) + (rng() - 0.5) * 10,
          y: kart.y - Math.sin(kart.angle) * (28 + i * 7) + (rng() - 0.5) * 10,
          vx: 0, vy: 0, life: 0.3, maxLife: 0.32, size: 6 + rng() * 7,
          colour: rng() < 0.5 ? '#ff9800' : '#ffd23f', gravity: 0, kind: 'flame',
        });
      }
    }
    G.commentary = COMMENTARY[4];
    toast('Picked up Comet Pepper!  SPACE / click to use');
    G.toast.until = G.time + 99;
    updatePositions();
    G.camera.x = p.x + Math.cos(p.angle) * 70;
    G.camera.y = p.y + Math.sin(p.angle) * 70;
    G.camera.zoom = 0.94;
  } else if (name === 'finish') {
    setupRace();
    G.screen = 'race';
    G.raceTime = 79.608;
    const offsets = [-96, -52, -24, -8, 0, -140, -190, -248];
    const bySlot = [...G.karts].sort((a, b) => a.gridSlot - b.gridSlot);
    bySlot.forEach((kart, i) => {
      placeKart(kart, LAPS * SAMPLES + offsets[i], (i % 3 - 1) * 34, 390);
      kart.lapTimes = [27.112, 26.405];
      kart.bestLap = 26.405;
    });
    const p = G.player;
    p.finished = true;
    p.finishTime = G.raceTime;
    p.lapTimes = [27.112, 26.405, 26.091];
    p.bestLap = 26.091;
    p.coins = 11;
    G.stats = { itemsUsed: 6, coinsCollected: 14, drifts: 9, bumps: 3, topSpeed: 612 };
    G.camera.x = p.x;
    G.camera.y = p.y;
    G.camera.zoom = 0.9;
    finishRace();
    G.banner = null;
  }
}

// ------------------------------------------------------------ headless test
// ?test=1 drives the player kart with the rival AI and fast-forwards a
// whole race synchronously, then reports into the status line. It exists so
// lap counting, item pickups and the finish order can be verified headless.
function runHeadlessTest() {
  setupRace();
  G.autopilot = true;
  G.player.ai = { skill: 0.985, aggression: 0.6, wobble: 10, itemDelay: [0.8, 2.2], laneSeed: 3.3, thinkAt: 0, targetLat: 0 };
  G.screen = 'race';
  const dt = 1 / 30;
  let steps = 0;
  const maxSteps = 30 * 300;
  while (!G.player.finished && steps < maxSteps) {
    G.time += dt;
    updateRace(dt);
    steps++;
  }
  const sorted = updatePositions();
  const result = {
    finished: G.player.finished,
    raceTime: Number(G.raceTime.toFixed(2)),
    playerPosition: G.player.position,
    playerLapTimes: G.player.lapTimes.map((t) => Number(t.toFixed(2))),
    coins: G.player.coins,
    itemsUsed: G.stats.itemsUsed,
    order: sorted.map((k) => k.racer.name),
    steps,
  };
  window.__testResult = result;
  announce(`TEST ${JSON.stringify(result)}`);
  document.title = `TEST ${result.finished ? 'PASS' : 'FAIL'} ${result.raceTime}s P${result.playerPosition}`;
}

// -------------------------------------------------------------------- boot
loadTrack(clamp(parseInt(params.get('track') || '0', 10) || 0, 0, TRACKS.length - 1));
if (SHOT) {
  setupShot(SHOT);
} else if (TEST_MODE) {
  runHeadlessTest();
} else {
  setupRace();
  G.screen = 'title';
  frameTitleCamera();
  announce(`${GAME_TITLE}. Press Start Race, choose a kart and a circuit, then race ${LAPS} laps against seven rivals.`);
}
window.__LDGP = { G, setupRace, startCountdown, useItem, updateRace, TRACKS, RACERS };

let lastTimestamp = performance.now();
function frame(now) {
  const dt = clamp((now - lastTimestamp) / 1000, 0, 0.033);
  lastTimestamp = now;
  if (!G.shotFrozen) {
    G.time += dt;
    if (G.screen === 'countdown') {
      G.countdown -= dt;
      const shown = Math.ceil(G.countdown - 0.9);
      if (shown !== G.countdownShown && shown >= 1 && shown <= 3) {
        G.countdownShown = shown;
        sound.countBeep(false);
      }
      // Karts rev on the grid: tiny shake, exhaust puffs.
      for (const kart of G.karts) {
        if (rng() < 0.3) {
          G.particles.push({
            x: kart.x - Math.cos(kart.angle) * 26, y: kart.y - Math.sin(kart.angle) * 26,
            vx: -Math.cos(kart.angle) * 60 + (rng() - 0.5) * 30,
            vy: -Math.sin(kart.angle) * 60 + (rng() - 0.5) * 30 - 14,
            life: 0.5, maxLife: 0.5, size: 4 + rng() * 5,
            colour: 'rgba(236,239,241,0.85)', gravity: -30, kind: 'smoke',
          });
        }
      }
      updateEffects(dt);
      snapCameraToPlayer();
      G.camera.zoom = lerp(G.camera.zoom, 0.8, 1 - Math.exp(-1.6 * dt));
      if (G.countdown <= 0.9) {
        G.screen = 'race';
        G.raceTime = 0;
        for (const kart of G.karts) kart.lapStart = 0;
        banner('GO!', 'First to the lanterns wins');
        sound.countBeep(true);
        announce('GO! Race started.');
      }
    } else if (G.screen === 'race') {
      updateRace(dt);
    } else if (G.screen === 'finish') {
      updateEffects(dt);
    } else if (G.screen === 'title' || G.screen === 'karts' || G.screen === 'tracks' || G.screen === 'howto') {
      // Slow drift over the start straight behind the menus.
      const p = pointAt(G.track, -40 + Math.sin(G.time * 0.07) * 46, Math.cos(G.time * 0.05) * 30);
      G.camera.x = lerp(G.camera.x, p.x, 1 - Math.exp(-0.8 * dt));
      G.camera.y = lerp(G.camera.y, p.y, 1 - Math.exp(-0.8 * dt));
      G.camera.zoom = lerp(G.camera.zoom, 0.66, 1 - Math.exp(-0.8 * dt));
      updateEffects(dt);
    }
  }
  render();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
