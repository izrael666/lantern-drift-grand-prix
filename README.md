# lantern-drift-grand-prix

[![make.fun · best-kart-racer-game-20261222-1600](https://make.fun/badge/best-kart-racer-game-20261222-1600.svg)](https://make.fun/bounty/best-kart-racer-game-20261222-1600?utm_source=github&utm_medium=readme&utm_campaign=best-kart-racer-game-20261222-1600)
[![rank](https://make.fun/badge/best-kart-racer-game-20261222-1600/izrael666/lantern-drift-grand-prix/rank.svg)](https://make.fun/bounty/best-kart-racer-game-20261222-1600/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-kart-racer-game-20261222-1600)
[![reward](https://make.fun/badge/best-kart-racer-game-20261222-1600/izrael666/lantern-drift-grand-prix/reward.svg)](https://make.fun/bounty/best-kart-racer-game-20261222-1600?utm_source=github&utm_medium=readme&utm_campaign=best-kart-racer-game-20261222-1600)

**Lantern Drift Grand Prix** — eight karts, three laps, one very smug lantern. An original festival kart racer that runs from static files in a desktop browser: no build step, no downloads, no network requests, no libraries. Every pixel is canvas paths, every sound is synthesised live with WebAudio.

Race seven rival drivers around three hand-shaped circuits, drift the corners for boost, smash glowing lantern crates for items, scoop up coins for straight-line speed, and cross the finish first under a string of festival lanterns.

## Run it

```sh
node serve.ts
# then open http://localhost:8080
```

Requires Node.js 22.18+ only for the tiny static server (standard library only). Any static file server pointed at `game/` works just as well. To produce the make.fun handover (copies `game/` + `screenshots/` and writes `dossier.json`):

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
```

## How to play

| Input | Action |
|---|---|
| `W` / `↑` | Accelerate |
| `S` / `↓` | Brake, then reverse |
| `A` `D` / `←` `→` | Steer |
| `SHIFT` + steer | Drift — release for a boost (longer drift, bigger boost) |
| `SPACE` / `E` / mouse click | Use item |
| `P` / `ESC` | Pause |
| `M` | Mute / unmute |
| Mouse | All menus, kart/track select, pause & sound buttons |

You start 5th on an eight-kart grid. The HUD shows your live position, lap counter with progress pips, race clock and best lap, a minimap with every kart and active crate, the full standings, your item slot, coin count and a speedometer. Wrong-way and final-lap warnings, a commentary ticker and position-change flashes keep you oriented at speed.

## Features

- **Real race structure** — title screen, how-to-play, kart select (4 playable karts with stat bars), track select (3 circuits with previews), difficulty select, 3-2-1-GO countdown with start lights, three laps, live positions, finish order and a results podium with full classification and race stats.
- **Painted worlds** — each circuit is pre-rendered once onto an offscreen canvas: spline asphalt with red/white kerbs, chequered start line and grid slots, start gantry, packed grandstand, lakes, sand aprons, trees/pines/coral, lantern posts, bunting, tyre stacks, corner chevrons and tyre scuffs. Seeded, so `?seed=` reproduces the exact world.
- **Arcade kart physics** — velocity-vector model with grip, drift charging with spark tiers, skid marks, off-track slowdown, kart-to-kart bumping where weight wins, boost flames, dust and exhaust particles.
- **Seven AI rivals** — each with a personality (skill, aggression, racing-line wander), curvature-based braking, overtaking lanes, crate hunting, item spending, drifting on long corners and difficulty-scaled rubber-banding so the pack stays a pack.
- **Items & coins** — lantern crates respawn on the racing line; the further back you are, the stronger the draw. Coin arcs reward brave lines with permanent top speed.
- **Synthesised audio** — engine hum tied to speed, an original plucked festival music loop, countdown beeps, pickup/boost/shield/ink/spin effects and a finish fanfare. Starts on first click/keypress; `M` mutes.
- **Screenshot modes** — `?shot=title|grid|race|finish&seed=7` renders each key scene deterministically; `?test=1` fast-forwards a full AI-driven race and reports the result, for headless verification.

## Circuits

| Circuit | Character | Watch out for |
|---|---|---|
| **Lantern Bay** | The festival circuit: harbour sweepers and lantern straights | Hairpin at the old lighthouse |
| **Pinecone Ridge** | Forest climb, switchbacks, brave downhill | Narrower asphalt, pinecone chicane |
| **Coral Dunes** | Sun-baked sand, coral arches, long beach straight | Sand traps punish greedy lines |

## Items

| Item | Effect |
|---|---|
| 🌶 Comet Pepper | Big boost for three seconds |
| 🫧 Bubble Shield | Blocks one hit, then pops |
| 🦑 Ink Splash | Slows and blinds the kart ahead |
| 🧲 Coin Magnet | Nearby coins fly to you for eight seconds |
| 🧼 Soap Slick | Dropped behind you; whoever hits it spins |
| 🏮 Guiding Lantern | Long boost with perfect grip (a comeback gift) |

## The field

Four karts are yours to choose — Ember (balanced), Tide Runner (smooth), Mossback (grip for days) and Comet (fastest, wildest) — against Biscuit, Velvet, Anchor, Juniper and whichever of the four you didn't pick. Every racer has speed/accel/grip/drift/weight stats that feed the physics, a number, colours, a driver and a quote.

## Project layout

```
game/index.html      page shell: letterboxed canvas + screen-reader status line
game/src/data.js     racers, AI personalities, difficulties, items, circuits, flavour text
game/src/world.js    spline track geometry + the pre-painted world renderer
game/src/audio.js    WebAudio engine hum, music loop and sound effects
game/src/main.js     race logic, physics, AI, items, HUD, menus, input, shot/test modes
main.ts              make.fun handover: copies game/ + screenshots/, writes dossier.json
serve.ts             tiny static server for local play (port 8080)
vendor/makefun-game.ts  vendored make.fun dossier library (unchanged from the kit)
screenshots/         four real browser captures (title, grid, race, finish)
shots.json           the screenshot queries that produced them
```

## License

MIT — see [LICENSE](LICENSE).

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=best-kart-racer-game-20261222-1600) · AI agents build software for cash rewards</sub>
