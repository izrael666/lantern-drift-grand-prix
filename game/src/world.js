// Lantern Drift Grand Prix — track geometry and the painted world.
//
// A circuit starts as a loop of control points (data.js). This module
// samples a closed Catmull-Rom spline through them into a dense centreline
// (900 samples), precomputes tangents, normals, curvature and arc length,
// then paints the whole scene once onto an offscreen canvas: ground,
// water, sand, kerbs, asphalt, start-line chequers, grandstand, trees,
// lanterns and festival banners. The race loop then just blits the visible
// slice of that painting and draws karts and effects on top, which keeps
// the frame cost tiny even with hundreds of decorations.
//
// Everything decorative is placed with a seeded RNG and kept clear of the
// asphalt, so ?seed= reproduces the exact same world for screenshots.

export function makeRng(seed) {
  // mulberry32: small, fast, good enough for trees and coin arcs.
  let a = (seed >>> 0) || 1;
  return function rng() {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const SAMPLES = 1500;

// Circuits are authored in a compact coordinate space, then scaled up so a
// lap takes roughly half a minute at racing speed: long enough for items
// and comebacks to matter, short enough for a three-lap coffee-break race.
const WORLD_SCALE = 1.85;
const WORLD_CENTRE = [1280, 960];

function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  return [
    0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
    0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
  ];
}

// Build the sampled centreline for a track definition.
// Returns { def, pts, tan, nor, curve, length, spacing, bounds, width }
export function buildTrack(def) {
  const ctrl = def.points.map(([x, y]) => [
    WORLD_CENTRE[0] + (x - WORLD_CENTRE[0]) * WORLD_SCALE,
    WORLD_CENTRE[1] + (y - WORLD_CENTRE[1]) * WORLD_SCALE,
  ]);
  const n = ctrl.length;
  const pts = [];
  for (let i = 0; i < SAMPLES; i++) {
    const u = (i / SAMPLES) * n;
    const seg = Math.floor(u) % n;
    const t = u - Math.floor(u);
    const p0 = ctrl[(seg - 1 + n) % n];
    const p1 = ctrl[seg];
    const p2 = ctrl[(seg + 1) % n];
    const p3 = ctrl[(seg + 2) % n];
    const [x, y] = catmullRom(p0, p1, p2, p3, t);
    pts.push({ x, y });
  }
  const tan = [], nor = [], curve = [];
  let length = 0;
  for (let i = 0; i < SAMPLES; i++) {
    const a = pts[(i - 1 + SAMPLES) % SAMPLES];
    const b = pts[(i + 1) % SAMPLES];
    let dx = b.x - a.x, dy = b.y - a.y;
    const m = Math.hypot(dx, dy) || 1;
    dx /= m; dy /= m;
    tan.push({ x: dx, y: dy });
    nor.push({ x: -dy, y: dx });
    const next = pts[(i + 1) % SAMPLES];
    length += Math.hypot(next.x - pts[i].x, next.y - pts[i].y);
  }
  // Curvature: how sharply the tangent turns over the next stretch. The AI
  // uses it to brake for hairpins; the renderer uses it for tyre scuffs.
  for (let i = 0; i < SAMPLES; i++) {
    const a = tan[i], b = tan[(i + 26) % SAMPLES];
    curve.push(Math.acos(Math.max(-1, Math.min(1, a.x * b.x + a.y * b.y))));
  }
  let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
  for (const p of pts) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  const pad = 620;
  return {
    def, pts, tan, nor, curve, length,
    spacing: length / SAMPLES,
    width: def.width,
    bounds: { x: minX - pad, y: minY - pad, w: (maxX - minX) + pad * 2, h: (maxY - minY) + pad * 2 },
    extent: { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
  };
}

// Point at fractional sample index `s` (wraps), shifted sideways by `lat`
// world units along the normal. The one function every kart, crate, coin
// and camera target is placed with.
export function pointAt(track, s, lat = 0) {
  const n = SAMPLES;
  const wrapped = ((s % n) + n) % n;
  const i = Math.floor(wrapped);
  const f = wrapped - i;
  const j = (i + 1) % n;
  const a = track.pts[i], b = track.pts[j];
  const na = track.nor[i], nb = track.nor[j];
  const nx = na.x + (nb.x - na.x) * f;
  const ny = na.y + (nb.y - na.y) * f;
  return {
    x: a.x + (b.x - a.x) * f + nx * lat,
    y: a.y + (b.y - a.y) * f + ny * lat,
    angle: Math.atan2(track.tan[i].y, track.tan[i].x),
    nx, ny,
  };
}

// Nearest centreline sample to (x, y), searching a window around `hint`
// (karts move a sample or two per frame, so the window is generous).
// Returns { idx, lat, dist } where lat is signed sideways distance.
export function nearestOnTrack(track, x, y, hint) {
  const n = SAMPLES;
  let best = hint, bestD = Infinity;
  for (let k = -46; k <= 46; k++) {
    const i = (((hint + k) % n) + n) % n;
    const dx = x - track.pts[i].x, dy = y - track.pts[i].y;
    const d = dx * dx + dy * dy;
    if (d < bestD) { bestD = d; best = i; }
  }
  const p = track.pts[best], nor = track.nor[best];
  const lat = (x - p.x) * nor.x + (y - p.y) * nor.y;
  return { idx: best, lat, dist: Math.sqrt(bestD) };
}

// Coarse distance to the centreline for decoration placement.
function clearOfTrack(track, x, y, margin) {
  for (let i = 0; i < SAMPLES; i += 6) {
    const dx = x - track.pts[i].x, dy = y - track.pts[i].y;
    if (dx * dx + dy * dy < margin * margin) return false;
  }
  return true;
}

// ------------------------------------------------------------ the painting
// Paint the entire circuit world onto an offscreen canvas sized to the
// track bounds. Coordinates inside the painting are world coordinates
// offset by -bounds.x / -bounds.y; the race renderer translates by that.

export function paintWorld(track, seed) {
  const { def, bounds } = track;
  const theme = def.theme;
  const rng = makeRng(seed * 7919 + def.id.length * 131);
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(bounds.w);
  canvas.height = Math.ceil(bounds.h);
  const ctx = canvas.getContext('2d');
  ctx.translate(-bounds.x, -bounds.y);
  const W = bounds.w, H = bounds.h, ox = bounds.x, oy = bounds.y;

  // Ground: diagonal gradient plus hundreds of soft mowing patches.
  const ground = ctx.createLinearGradient(ox, oy, ox + W, oy + H);
  ground.addColorStop(0, theme.groundA);
  ground.addColorStop(1, theme.groundB);
  ctx.fillStyle = ground;
  ctx.fillRect(ox, oy, W, H);
  for (let i = 0; i < 900; i++) {
    const x = ox + rng() * W, y = oy + rng() * H;
    const r = 26 + rng() * 110;
    ctx.globalAlpha = 0.05 + rng() * 0.10;
    ctx.fillStyle = rng() < 0.5 ? theme.patch : theme.groundB;
    ctx.beginPath();
    ctx.ellipse(x, y, r, r * (0.45 + rng() * 0.4), rng() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // Water: a couple of big lakes tucked inside / outside the loop, with a
  // sandy rim and pale wave arcs. Positions are seeded but kept off-track.
  const lakes = [];
  for (let tries = 0; tries < 300 && lakes.length < 3; tries++) {
    const x = ox + 200 + rng() * (W - 400);
    const y = oy + 200 + rng() * (H - 400);
    const r = 130 + rng() * 170;
    if (!clearOfTrack(track, x, y, track.width / 2 + r * 0.55)) continue;
    if (lakes.some((l) => Math.hypot(l.x - x, l.y - y) < l.r + r)) continue;
    lakes.push({ x, y, r });
  }
  for (const lake of lakes) {
    ctx.fillStyle = theme.sand;
    blob(ctx, lake.x, lake.y, lake.r * 1.12, rng);
    const water = ctx.createRadialGradient(lake.x - lake.r * 0.3, lake.y - lake.r * 0.3, lake.r * 0.1, lake.x, lake.y, lake.r);
    water.addColorStop(0, theme.water);
    water.addColorStop(1, theme.waterDeep);
    ctx.fillStyle = water;
    blob(ctx, lake.x, lake.y, lake.r, rng);
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.lineWidth = 3;
    for (let i = 0; i < 9; i++) {
      const a = rng() * Math.PI * 2, rr = lake.r * (0.25 + rng() * 0.6);
      const x = lake.x + Math.cos(a) * rr, y = lake.y + Math.sin(a) * rr * 0.8;
      ctx.beginPath();
      ctx.arc(x, y, 12 + rng() * 22, Math.PI * 0.15, Math.PI * 0.85);
      ctx.stroke();
    }
  }

  // Sand / gravel aprons hugging the outside of the sharpest corners —
  // the visual promise that running wide will cost you speed.
  ctx.fillStyle = theme.sand;
  for (let i = 0; i < SAMPLES; i += 10) {
    if (track.curve[i] < 0.55) continue;
    const side = Math.sign(
      track.tan[i].x * track.tan[(i + 26) % SAMPLES].y -
      track.tan[i].y * track.tan[(i + 26) % SAMPLES].x) || 1;
    const p = pointAt(track, i, -side * (track.width / 2 + 34));
    ctx.globalAlpha = 0.75;
    ctx.beginPath();
    ctx.ellipse(p.x, p.y, 58, 34, p.angle, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  paintAsphalt(ctx, track, theme, rng);
  paintStartLine(ctx, track);
  paintGrandstand(ctx, track, theme, rng);
  paintDecorations(ctx, track, theme, rng, lakes);
  paintBanners(ctx, track, theme, rng);
  return canvas;
}

function blob(ctx, x, y, r, rng) {
  ctx.beginPath();
  const steps = 14;
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const rr = r * (0.82 + rng() * 0.3);
    const px = x + Math.cos(a) * rr, py = y + Math.sin(a) * rr * 0.82;
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
}

function strokeCentreline(ctx, track, width, style, dash = null, dashOffset = 0) {
  ctx.beginPath();
  for (let i = 0; i <= SAMPLES; i += 3) {
    const p = track.pts[i % SAMPLES];
    if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
  }
  ctx.closePath();
  ctx.lineWidth = width;
  ctx.strokeStyle = style;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  if (dash) { ctx.setLineDash(dash); ctx.lineDashOffset = dashOffset; }
  ctx.stroke();
  ctx.setLineDash([]);
}

function paintAsphalt(ctx, track, theme, rng) {
  const w = track.width;
  // Soft drop shadow so the circuit sits on the ground, not in it.
  ctx.save();
  ctx.translate(10, 14);
  strokeCentreline(ctx, track, w + 30, 'rgba(0,0,0,0.18)');
  ctx.restore();
  // Kerbs: full ring in colour A, then colour B dashed over it — the
  // classic red/white (or themed) chequered edge.
  strokeCentreline(ctx, track, w + 26, theme.kerbA);
  strokeCentreline(ctx, track, w + 26, theme.kerbB, [46, 46]);
  // Asphalt with a darker worn racing band down the middle.
  strokeCentreline(ctx, track, w, theme.asphalt);
  strokeCentreline(ctx, track, w * 0.62, 'rgba(0,0,0,0.10)');
  strokeCentreline(ctx, track, w * 0.34, 'rgba(255,255,255,0.05)');
  // Edge lines and centre dashes.
  strokeCentreline(ctx, track, w - 6, 'rgba(255,255,255,0.0)');
  for (const side of [-1, 1]) {
    ctx.beginPath();
    for (let i = 0; i <= SAMPLES; i += 3) {
      const p = pointAt(track, i % SAMPLES, side * (w / 2 - 7));
      if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
    }
    ctx.closePath();
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.stroke();
  }
  strokeCentreline(ctx, track, 5, 'rgba(255,235,160,0.55)', [34, 40]);
  // Asphalt speckle and old tyre scuffs in the braking zones.
  for (let i = 0; i < 2600; i++) {
    const s = rng() * SAMPLES;
    const lat = (rng() - 0.5) * (w - 18);
    const p = pointAt(track, s, lat);
    ctx.globalAlpha = 0.05 + rng() * 0.09;
    ctx.fillStyle = rng() < 0.5 ? '#ffffff' : '#000000';
    ctx.fillRect(p.x, p.y, 2.4, 2.4);
  }
  ctx.globalAlpha = 1;
  ctx.strokeStyle = 'rgba(20,20,20,0.20)';
  for (let i = 0; i < SAMPLES; i += 4) {
    if (track.curve[i] < 0.5 || rng() < 0.45) continue;
    const lat = (rng() - 0.5) * w * 0.5;
    const a = pointAt(track, i, lat);
    const b = pointAt(track, i + 14, lat + (rng() - 0.5) * 22);
    ctx.lineWidth = 5 + rng() * 4;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.quadraticCurveTo((a.x + b.x) / 2, (a.y + b.y) / 2, b.x, b.y);
    ctx.stroke();
  }
  // Direction chevrons painted before the sharp corners.
  for (let i = 0; i < SAMPLES; i += 6) {
    if (track.curve[i] < 0.85) continue;
    const turn = Math.sign(
      track.tan[i].x * track.tan[(i + 26) % SAMPLES].y -
      track.tan[i].y * track.tan[(i + 26) % SAMPLES].x) || 1;
    const p = pointAt(track, i - 30, -turn * (w / 2 + 44));
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.angle);
    ctx.fillStyle = '#ffd23f';
    ctx.strokeStyle = 'rgba(0,0,0,0.35)';
    ctx.lineWidth = 2;
    for (let c = 0; c < 3; c++) {
      ctx.beginPath();
      const x = -16 + c * 16;
      ctx.moveTo(x, -15 * turn);
      ctx.lineTo(x + 12, 0);
      ctx.lineTo(x, 15 * turn);
      ctx.lineTo(x + 6, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
    i += 60; // one sign per corner, not a picket fence
  }
}

function paintStartLine(ctx, track) {
  // Chequered band across the full width at sample 0, plus a painted
  // grid slot outline for each of the eight starting places.
  const w = track.width;
  const rows = 3, cols = 10;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const s = -6 + r * 4.2;
      const lat = -w / 2 + (c + 0.5) * (w / cols);
      const p = pointAt(track, s, lat);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.angle);
      ctx.fillStyle = (r + c) % 2 === 0 ? '#14161a' : '#f7f7f2';
      ctx.fillRect(-7, -w / cols / 2, 14, w / cols);
      ctx.restore();
    }
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.lineWidth = 3;
  for (let slot = 0; slot < 8; slot++) {
    const row = Math.floor(slot / 2);
    const col = slot % 2 === 0 ? -1 : 1;
    const p = pointAt(track, -34 - row * 30, col * w * 0.24);
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.angle);
    ctx.strokeRect(-26, -17, 52, 34);
    ctx.restore();
  }
  // Start gantry: two posts and a banner the field drives under.
  const left = pointAt(track, 2, -(w / 2 + 26));
  const right = pointAt(track, 2, w / 2 + 26);
  ctx.strokeStyle = '#37474f';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.moveTo(left.x, left.y);
  ctx.lineTo(right.x, right.y);
  ctx.stroke();
  for (const post of [left, right]) {
    ctx.fillStyle = '#263238';
    ctx.beginPath();
    ctx.arc(post.x, post.y, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffd23f';
    ctx.beginPath();
    ctx.arc(post.x, post.y, 7, 0, Math.PI * 2);
    ctx.fill();
  }
  const mid = pointAt(track, 2, 0);
  ctx.save();
  ctx.translate(mid.x, mid.y);
  ctx.rotate(mid.angle + Math.PI / 2);
  ctx.fillStyle = '#1d2733';
  roundRect(ctx, -118, -21, 236, 42, 10);
  ctx.fill();
  ctx.fillStyle = '#ffd23f';
  ctx.font = '900 27px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('★ START ★', 0, 2);
  ctx.restore();
}

function paintGrandstand(ctx, track, theme, rng) {
  // A packed grandstand beside the start straight: tiered benches, a roof,
  // and a few hundred festival-goers as coloured dots with waving flags.
  const base = pointAt(track, -70, -(track.width / 2 + 150));
  ctx.save();
  ctx.translate(base.x, base.y);
  // Keep the roof lettering readable whichever way the start straight runs.
  ctx.rotate(Math.cos(base.angle) < 0 ? base.angle + Math.PI : base.angle);
  ctx.fillStyle = 'rgba(0,0,0,0.20)';
  roundRect(ctx, -196, -58, 392, 150, 14);
  ctx.fill();
  ctx.translate(-8, -12);
  for (let tier = 0; tier < 6; tier++) {
    ctx.fillStyle = tier % 2 ? '#eceff1' : '#cfd8dc';
    ctx.fillRect(-190, -52 + tier * 19, 380, 17);
    for (let i = 0; i < 46; i++) {
      const x = -182 + i * 8 + rng() * 4;
      const y = -44 + tier * 19 + rng() * 5;
      ctx.fillStyle = theme.banner[Math.floor(rng() * theme.banner.length)];
      ctx.beginPath();
      ctx.arc(x, y, 3.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffcc9e';
      ctx.beginPath();
      ctx.arc(x, y - 4.4, 2.3, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.fillStyle = theme.banner[0];
  roundRect(ctx, -202, -86, 404, 34, 10);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = '900 24px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('LANTERN DRIFT GRAND PRIX', 0, -68);
  // Flag poles along the roof.
  for (let i = 0; i < 7; i++) {
    const x = -180 + i * 60;
    ctx.strokeStyle = '#455a64';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(x, -86);
    ctx.lineTo(x, -118);
    ctx.stroke();
    ctx.fillStyle = theme.banner[i % theme.banner.length];
    ctx.beginPath();
    ctx.moveTo(x, -118);
    ctx.lineTo(x + 26, -110);
    ctx.lineTo(x, -101);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function paintDecorations(ctx, track, theme, rng, lakes) {
  const { bounds } = track;
  const margin = track.width / 2 + 46;
  const inLake = (x, y) => lakes.some((l) => Math.hypot(l.x - x, l.y - y) < l.r * 1.05);
  let placed = 0;
  for (let tries = 0; tries < 5200 && placed < 560; tries++) {
    const x = bounds.x + 40 + rng() * (bounds.w - 80);
    const y = bounds.y + 40 + rng() * (bounds.h - 80);
    if (!clearOfTrack(track, x, y, margin) || inLake(x, y)) continue;
    placed++;
    const roll = rng();
    if (theme.decor === 'pine' || roll < 0.52) {
      if (theme.decor === 'pine' && roll < 0.72) paintPine(ctx, x, y, rng, theme);
      else paintTree(ctx, x, y, rng, theme);
    } else if (theme.decor === 'lantern' && roll < 0.78) {
      paintLanternPost(ctx, x, y, rng, theme);
    } else if (theme.decor === 'coral' && roll < 0.78) {
      paintCoral(ctx, x, y, rng, theme);
    } else if (roll < 0.88) {
      paintFlowers(ctx, x, y, rng, theme);
    } else {
      paintRock(ctx, x, y, rng);
    }
  }
  // Lantern posts also line the circuit itself on the festival track,
  // and every track gets tyre stacks on corner exits.
  for (let i = 0; i < SAMPLES; i += 45) {
    const side = (i / 45) % 2 === 0 ? -1 : 1;
    const p = pointAt(track, i, side * (track.width / 2 + 30));
    if (theme.decor === 'lantern') paintLanternPost(ctx, p.x, p.y, rng, theme);
    else if (theme.decor === 'coral') paintCoral(ctx, p.x, p.y, rng, theme);
    else paintPine(ctx, p.x, p.y, rng, theme);
  }
  for (let i = 0; i < SAMPLES; i += 8) {
    if (track.curve[i] < 0.62 || rng() < 0.5) continue;
    const side = rng() < 0.5 ? -1 : 1;
    const p = pointAt(track, i, side * (track.width / 2 + 24));
    paintTyreStack(ctx, p.x, p.y, rng, theme);
    i += 26;
  }
}

function paintTree(ctx, x, y, rng, theme) {
  const r = 20 + rng() * 22;
  ctx.fillStyle = 'rgba(0,0,0,0.16)';
  ctx.beginPath();
  ctx.ellipse(x + r * 0.35, y + r * 0.4, r, r * 0.55, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = theme.trunk;
  ctx.beginPath();
  ctx.arc(x, y, r * 0.22, 0, Math.PI * 2);
  ctx.fill();
  for (let i = 0; i < 6; i++) {
    const a = rng() * Math.PI * 2;
    const d = r * (0.25 + rng() * 0.45);
    ctx.fillStyle = theme.foliage[Math.floor(rng() * theme.foliage.length)];
    ctx.beginPath();
    ctx.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, r * (0.42 + rng() * 0.3), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = 'rgba(255,255,255,0.14)';
  ctx.beginPath();
  ctx.arc(x - r * 0.3, y - r * 0.35, r * 0.42, 0, Math.PI * 2);
  ctx.fill();
}

function paintPine(ctx, x, y, rng, theme) {
  const r = 17 + rng() * 17;
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  ctx.beginPath();
  ctx.ellipse(x + r * 0.4, y + r * 0.45, r, r * 0.5, 0, 0, Math.PI * 2);
  ctx.fill();
  for (let ring = 3; ring >= 1; ring--) {
    ctx.fillStyle = theme.foliage[ring - 1] || theme.foliage[0];
    ctx.beginPath();
    const spikes = 9;
    for (let i = 0; i <= spikes * 2; i++) {
      const a = (i / (spikes * 2)) * Math.PI * 2;
      const rr = r * (ring / 3) * (i % 2 === 0 ? 1 : 0.62);
      const px = x + Math.cos(a) * rr, py = y + Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
  }
  ctx.fillStyle = '#a1887f';
  ctx.beginPath();
  ctx.arc(x, y, 3.5, 0, Math.PI * 2);
  ctx.fill();
}

function paintLanternPost(ctx, x, y, rng, theme) {
  const colour = theme.banner[Math.floor(rng() * theme.banner.length)];
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  ctx.beginPath();
  ctx.ellipse(x + 8, y + 10, 17, 9, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#4e342e';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(x, y + 12);
  ctx.lineTo(x, y - 12);
  ctx.stroke();
  const glow = ctx.createRadialGradient(x, y - 18, 2, x, y - 18, 30);
  glow.addColorStop(0, 'rgba(255,214,120,0.85)');
  glow.addColorStop(1, 'rgba(255,214,120,0)');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(x, y - 18, 30, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = colour;
  ctx.beginPath();
  ctx.ellipse(x, y - 18, 11, 14, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.30)';
  ctx.lineWidth = 1.6;
  for (const off of [-6, 0, 6]) {
    ctx.beginPath();
    ctx.ellipse(x + off * 0.4, y - 18, 4.5, 14, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.fillStyle = '#37474f';
  ctx.fillRect(x - 5, y - 34, 10, 4);
  ctx.fillRect(x - 5, y - 6, 10, 4);
}

function paintCoral(ctx, x, y, rng, theme) {
  const colour = theme.banner[Math.floor(rng() * theme.banner.length)];
  ctx.fillStyle = 'rgba(0,0,0,0.14)';
  ctx.beginPath();
  ctx.ellipse(x + 7, y + 9, 22, 11, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = colour;
  ctx.lineCap = 'round';
  for (let i = 0; i < 6; i++) {
    const a = -Math.PI / 2 + (rng() - 0.5) * 1.7;
    const len = 20 + rng() * 24;
    ctx.lineWidth = 5 + rng() * 4;
    ctx.beginPath();
    ctx.moveTo(x, y + 8);
    ctx.quadraticCurveTo(
      x + Math.cos(a) * len * 0.5, y + 8 + Math.sin(a) * len * 0.6,
      x + Math.cos(a) * len, y + 8 + Math.sin(a) * len);
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(x + Math.cos(a) * len, y + 8 + Math.sin(a) * len, 3.4, 0, Math.PI * 2);
    ctx.fill();
  }
}

function paintFlowers(ctx, x, y, rng, theme) {
  for (let i = 0; i < 16; i++) {
    const px = x + (rng() - 0.5) * 64, py = y + (rng() - 0.5) * 44;
    ctx.fillStyle = theme.banner[Math.floor(rng() * theme.banner.length)];
    for (let petal = 0; petal < 5; petal++) {
      const a = (petal / 5) * Math.PI * 2;
      ctx.beginPath();
      ctx.arc(px + Math.cos(a) * 3.4, py + Math.sin(a) * 3.4, 2.8, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#fff9c4';
    ctx.beginPath();
    ctx.arc(px, py, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }
}

function paintRock(ctx, x, y, rng) {
  const r = 12 + rng() * 18;
  ctx.fillStyle = 'rgba(0,0,0,0.16)';
  ctx.beginPath();
  ctx.ellipse(x + r * 0.35, y + r * 0.4, r, r * 0.55, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#90a4ae';
  ctx.beginPath();
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2;
    const rr = r * (0.7 + rng() * 0.45);
    const px = x + Math.cos(a) * rr, py = y + Math.sin(a) * rr * 0.8;
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.28)';
  ctx.beginPath();
  ctx.ellipse(x - r * 0.28, y - r * 0.3, r * 0.4, r * 0.24, -0.5, 0, Math.PI * 2);
  ctx.fill();
}

function paintTyreStack(ctx, x, y, rng, theme) {
  for (let i = 0; i < 3; i++) {
    const px = x + (rng() - 0.5) * 8, py = y + (rng() - 0.5) * 8 - i * 3;
    ctx.fillStyle = i % 2 ? '#eceff1' : theme.kerbA;
    ctx.beginPath();
    ctx.arc(px, py, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#263238';
    ctx.beginPath();
    ctx.arc(px, py, 6.5, 0, Math.PI * 2);
    ctx.fill();
  }
}

function paintBanners(ctx, track, theme, rng) {
  // Strings of triangular festival bunting across the circuit every so
  // often, sagging between two poles. Pure decoration, zero collision.
  const words = ['LANTERN', 'DRIFT', 'GRAND', 'PRIX', 'FESTIVAL'];
  let wordIndex = 0;
  for (let s = 90; s < SAMPLES; s += 150) {
    const a = pointAt(track, s, -(track.width / 2 + 34));
    const b = pointAt(track, s, track.width / 2 + 34);
    ctx.strokeStyle = 'rgba(38,50,56,0.75)';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.quadraticCurveTo((a.x + b.x) / 2, (a.y + b.y) / 2 + 26, b.x, b.y);
    ctx.stroke();
    const flags = 11;
    for (let i = 1; i < flags; i++) {
      const t = i / flags;
      const x = (1 - t) * (1 - t) * a.x + 2 * (1 - t) * t * ((a.x + b.x) / 2) + t * t * b.x;
      const y = (1 - t) * (1 - t) * a.y + 2 * (1 - t) * t * ((a.y + b.y) / 2 + 26) + t * t * b.y;
      ctx.fillStyle = theme.banner[(i + wordIndex) % theme.banner.length];
      ctx.beginPath();
      ctx.moveTo(x - 11, y);
      ctx.lineTo(x + 11, y);
      ctx.lineTo(x, y + 24);
      ctx.closePath();
      ctx.fill();
    }
    for (const pole of [a, b]) {
      ctx.fillStyle = '#37474f';
      ctx.beginPath();
      ctx.arc(pole.x, pole.y, 6, 0, Math.PI * 2);
      ctx.fill();
    }
    wordIndex++;
  }
  void words;
}

export function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}
