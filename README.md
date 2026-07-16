# WRECKAGE

**One tower. Everyone. Today. Drop it inside the line.**

WRECKAGE is a daily demolition game inside a Reddit post. The subreddit shares one procedurally built tower each UTC day. You place up to three charges, detonate, and watch a live Matter collapse. Accuracy ranks how much mass lands in the yellow footprint. Tomorrow the silhouette changes.

## Why it hits

- **Phaser is the product.** Two hundred plus bodies, staged wake, floor chains, debris ribbons, dual slow-mo, particles, camera drama. The collapse is not a cutscene. It is the game.
- **Shared daily seed.** Skill and spite scale on the same building as your neighbors.
- **Real score.** Server recomputes accuracy from rest positions. Leaderboards mean something.
- **Levels that hurt in a good way.** Same tower with three charges, then two, then one.
- **Social hooks.** Post the collapse to comments. Dare a friend. Load real ghost placements from someone who already scored.

## The loop

1. Expand. Read the tower and the yellow landing zone.
2. Place charges (or try the pro layout, or a rival ghost).
3. Hold the plunger. Detonate. Watch Matter tear the structure down.
4. Take stars, points, and rank. Post brag. Climb the board.
5. Push L2 / L3 with fewer charges. Come back tomorrow for a new tower.

## Built with

| Layer | Tech |
|-------|------|
| Client | Phaser 4.2 + Matter physics |
| Server | Hono, Redis, daily generation, authoritative scoring |
| Shared | Building gen, scoring, replay codec, rewards |

## Run it

```bash
npm install
npx devvit login
npm run type-check
npm run test:wreckage
npm run build
npm run dev
npx devvit upload
```

Node **>= 22.2**.

## Commands

| Command | What it does |
|---------|----------------|
| `npm run build` | Production bundles |
| `npm run type-check` | TypeScript project build |
| `npm run test:wreckage` | Generator, scoring, replay tests |
| `npm run dev` | Devvit playtest |
| `npm run deploy` | Type-check, lint, upload |
| `npm run launch` | Deploy then publish |

## License

BSD-3-Clause.
