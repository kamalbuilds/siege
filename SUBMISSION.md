# SIEGE

## One-line pitch

Build a trap-filled keep, slingshot-raid other players, and wake up to cinematic replays of who hit you overnight.

## Track targeting (Hook / Phaser / UGC / Retention) and why

**Primary: Best App with a Hook.**  
The product is the return trigger. While you are gone, real players (and ghost keep-lords when population is thin) raid your published keep. The next open is the Night Report: packed Matter trajectories of those raids, then PATCH or REVENGE. That is day-after-day pull, not a daily reset sticker.

**Secondary: Best Use of Phaser.**  
Client combat is Phaser 4 + Matter.js: slingshot arcs, walls with HP, flippers, TNT chains, kinematic portcullis, hit-stop, particles. Ghost sieges run headless Matter on the server so Night Report is never empty on day one.

## What it is (player loop in 10 seconds)

1. Feed card shows "TAP TO RAID" (or "you were raided overnight").
2. Expand: slingshot is already armed against a keep.
3. Drag, release, first shot under ~15s from open.
4. Publish your own keep, spend daily shots raiding.
5. Next day: Night Report → patch the breach or revenge-raid the attacker.

## Why we built it

Hook-y on this hackathon means a reason to return tomorrow, not a novelty theme. Async PvP with ownership, rating bleed, and overnight theater is that reason. Cold open raids a seed keep so a judge never waits for multiplayer population. Reddit-y comes from living inside a post and challenging real `u/` handles, not from karma cosplay.

## How it works (architecture)

| Layer | Role |
|-------|------|
| **Devvit webview** | `splash.html` inline feed card; `game.html` expanded via `requestExpandedMode` |
| **Phaser 4.2 + Matter** | Keep editor, live raids, replay scrub, Night Report, leaderboard |
| **Hono API** | Matchmake, publish keep, settle raid, night report queue, friend raid by username, share/dare comments |
| **Redis** | Player profiles, keeps, ratings, daily shot budgets, replay blobs, leaderboards (sorted sets) |
| **Scheduler** | Daily reset cron; ghost siege path so seed/low-pop worlds still produce Night Report content |
| **Shared codec** | Packed trajectories validated on settle (server trust boundary, not blind client scores) |

Scenes: Boot → Home / KeepEditor / Raid / Replay / NightReport / Leaderboard. Mobile portrait (~390×844), FIT scale, no outer scroll.

## Virality / hook (why return tomorrow + why share)

**Return:** Night Report is the product. Unread overnight raids, rating changes, and a named attacker list make "did my flipper hold?" a standing question. Daily shot budget paces revenge.

**Share:** POST DARE to the post comments (feed-native, not clipboard-first). Friend raid overlay targets `u/username` in-game. Crest/renown chip on splash and raid HUD makes identity portable across sessions.

## Reddit-native features

- Async multiplayer: your keep is the level other people play while you are offline.
- Night Report replays of real raids, not a static "you lost" toast.
- Friend challenge: enter a rival's Reddit username and raid their keep.
- Crest chip (username, renown from account signal, not "karma game" theming).
- Share/dare as `reddit.submitComment` on the game post when `postId` is present.
- Moderator menu creates the arena post; install trigger bootstraps the sub.

Not karma-as-theme: stone, keeps, and rating. Reddit is the social graph and distribution surface.

## Demo post / subreddit

| Field | Value |
|-------|--------|
| Subreddit | [r/siege_keep_dev](https://www.reddit.com/r/siege_keep_dev) |
| App owner | [u/0xkamal7](https://www.reddit.com/user/0xkamal7) |
| Devvit package | `siege-keep` |
| Demo post | *(mod menu: "Create a new post" → paste URL here after publish)* |

## Tech stack

- **Client:** Phaser 4.2, Matter.js, Vite 8, TypeScript
- **Server:** Hono, `@devvit/web` / `@devvit/start` 0.13.6, headless Matter for ghosts
- **State:** Redis (`hSet`/`hGetAll`, sorted sets for boards)
- **Platform:** Devvit Web, Node >= 22.2, BSD-3-Clause scaffold lineage

## What judges should do first (60s path)

1. Open the demo post on mobile or desktop Reddit.
2. Tap the inline card → expand → **TAP TO RAID** / armed slingshot.
3. Fire one shot; watch Matter resolve against walls or gem.
4. Soft gate into build: place a few pieces, publish.
5. Open Home → **RAID A FRIEND** (or Night Report if raids already queued).
6. Optional: post a dare comment from the share CTA.

If the sub is quiet, seed keeps + ghost cron still deliver a real raid and a reportable replay path.

## Proof of production (no mocks)

- Real Devvit package `siege-keep` with Redis + Reddit permissions, playtest sub `siege_keep_dev`.
- Keep publish and raid settle hit Redis; replays are packed codecs, not hard-coded animations.
- Ghost siege test: `npm run test:ghost` (headless raid + validation roundtrip).
- Friend raid is an in-game parchment form calling matchmake with `challengeUsername`, not `window.prompt`.
- Share path prefers feed comment API; clipboard is fallback only.
- Art and piece sheets under `public/assets/`; physics sizes stay Matter-correct with painted layers for polish.
