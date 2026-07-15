# WRECKAGE

**Daily demolition. 3 charges. Drop the building inside the line.**

Devvit package name: **`wreckage-game`**

WRECKAGE is the Phaser showcase: a procedurally generated multi-story building each UTC day, three explosive charges, and a live **Matter.js** collapse with staged wake, soft floor joints, debris ribbons, dual slow-mo, and multi-layer particles.

Accuracy scoring ranks how much of the wreck lands in the target footprint.

## Play loop

1. **Reveal** today's building and pulsing footprint.
2. **Place** up to 3 charges (drag, radius preview, danger heat).
3. **Detonate** (hold-to-confirm) and watch the structure fail.
4. **Result:** accuracy %, rank, personal best, share brag line, tomorrow silhouette teaser.
5. **Hook:** new building every day; chase top accuracy and streaks.

## Stack

| Layer | Tech |
|-------|------|
| Client | Phaser 4.2 + Matter (primary physics stage) |
| Server | Hono, Redis, daily building generation, authoritative scoring |
| Platform | Devvit Web |

## Setup

```bash
cd apps/wreckage
npm install
npx devvit login
```

Node **>= 22.2** required.

## Develop and deploy

```bash
npm run type-check
npm run build
npm run test:wreckage
npm run dev
npx devvit upload
# or npm run deploy
```

Optional `dev.subreddit` in `devvit.json` for a fixed playtest sub (e.g. `wreckage_game_dev`).

## Project layout

```
src/
  client/
    scenes/         # Boot, Preloader, BuildingReveal, ChargePlacement, Collapse, Result, Replay, Leaderboard
    lib/            # textures, buildingView, digits, sfx, replayPlayer, net
  server/
    core/           # dailyBuilding, post, redis
    routes/         # api, jobs, menu, triggers
  shared/           # buildingGen, scoring, contract, replayCodec, types, constants
public/assets/      # bg, logo, blueprint piece sheet
tools/test-wreckage.ts
```

## Phaser highlights

- 200+ dynamic bodies with **staged activation** (only charge-adjacent bodies start awake)
- Soft **floor constraints** so structures tear as connected chains
- Temporary **cloth-like debris ribbons** (Matter constraints, capped count)
- Dual **slow-mo** tied to Matter `timeScale`
- Camera punch, follow, settle choreography
- Multi-layer particles (dust, sparks, confetti) and combo callouts

Gameplay chip sizes always match physics; painted art is layered for polish.

## Tests

```bash
npm run test:wreckage     # generator, scoring, replay packing (hundreds of assertions)
npm run type-check
npm run lint
```

## Spec

[../../specs/WRECKAGE-SPEC.md](../../specs/WRECKAGE-SPEC.md)

## Commands

| Script | Description |
|--------|-------------|
| `npm run build` | Production bundles |
| `npm run type-check` | `tsc --build` |
| `npm run test:wreckage` | Logic / replay tests |
| `npm run dev` | Playtest |
| `npm run deploy` | Type-check + lint + upload |
| `npm run launch` | Deploy + publish |

## License

BSD-3-Clause. Scaffolded from the official Devvit Phaser template.
