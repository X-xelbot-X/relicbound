# Relicbound

A first-person roguelike about a relic that never stays in your hands. Pseudo-3D raycasting, a procedural labyrinth on every floor, real-time one-hit-death combat, permanent upgrades between runs, an Endless Descent mode and full touch controls — built with TypeScript and Canvas, no game engine.

**Play online:** https://x-xelbot-x.github.io/relicbound/

![Relicbound title screen](docs/screenshots/menu.png)

## The relic rule

- The relic is your only weapon — you cannot strike without it. Walk over it to claim it.
- **Fail to kill** a guardian and the relic is torn out of your hand and reappears far away, near the monsters. You have to find it again.
- Only a **killing blow** keeps the relic in your hand.
- One touch from any guardian kills you. No health bar, no healing — only your feet, Dash and Ward.

![The relic humming in a corridor](docs/screenshots/relic.png)

There is no minimap and no compass. When the relic is lost it hums louder the closer you are (by path distance), panned left or right, with a slow "exhale" pulse, and casts a pale cyan glow.

## The Vault (normal run)

| Floor | Boss | Hits | Behaviour |
| --- | --- | --- | --- |
| 1 | Hollow Stalker | 3 | Swift claw |
| 2 | Cinder Brute | 5 | Swings, ground slam and charge; enrages at half strength |
| 3 | The Vault Warden + 2 Husks | 6 | Charges, slams and swings; Husks have 1 hit each and are optional bonus essence |

Killing the boss opens a portal to the next floor. Clearing floor 3 wins the run and unlocks **Endless Descent**: the three-floor cycle repeats forever, with tougher, faster, shorter-windup bosses, more Husks and a larger essence multiplier. Your record is the deepest depth reached.

![Boss telegraph and HUD](docs/screenshots/boss.png)

Every attack shows an amber flare while it winds up; its direction locks in when the windup starts. Watch for the flare, listen for the cue, then step out or dash through.

## Abilities

| Ability | Input | Notes |
| --- | --- | --- |
| Strike | Left mouse / Strike button | Short frontal cone, needs the relic |
| Dash | Space / Dash button | Burst of speed with brief invulnerability, from the start |
| Resonance | Q / Pulse button | Unlock for 40 essence: for ~5 s, cyan arrows point to the relic and red arrows to nearby guardians (~12 s cooldown) |
| Relic Ward | F, right mouse / Ward button | Unlock for 90 essence: a short window that shatters the next lethal blow (~15 s cooldown) |

## Progression

Essence is earned from hits, kills, floors and victories, and is banked even if you fall. It is saved in versioned `localStorage`.

- **Unlocks:** Resonance (40), Relic Ward (90).
- **Permanent upgrades:** Keen Edge, Fleet Feet, Phantom Step, Attunement, Ward Focus, Vault Affinity.
- **Records:** Vault clears, fastest clear, deepest descent, runs, kills, hits, lifetime essence.
- **Settings:** mouse and touch sensitivity, volume, FOV, graphics quality (auto/low/mid/high), controls mode (auto / keyboard & mouse / touch).

![Upgrades and unlocks](docs/screenshots/shop.png)

## Controls

**Desktop**

- Move / strafe: `W A S D`
- Look: mouse (pointer lock) or `←` `→`
- Strike: left mouse button
- Dash: `Space`
- Resonance: `Q`
- Ward: `F` or right mouse button
- Pause: `Esc` · Mute: `M`

**Touch (phones and tablets, landscape)**

- Left thumb: floating joystick to move, and an arc of buttons above it to Strike, Dash, Ward and pulse Resonance. Slide from the stick onto a button — movement carries on briefly (~0.25 s) while the action fires.
- Right thumb / right half of the screen: look only.
- Dash goes in the direction of the stick, or forward if the stick is neutral.
- Pickup is automatic; there is a pause button in the HUD. In portrait the game asks you to rotate the device.
- Start requests fullscreen and unlocks audio; scroll, zoom and context menus are suppressed.

![Touch layout](docs/screenshots/touch.png)

## Screenshots

| | |
| :---: | :---: |
| ![Relic in the dark](docs/screenshots/relic.png) | ![Boss fight](docs/screenshots/boss.png) |
| ![Upgrades](docs/screenshots/shop.png) | ![Records](docs/screenshots/records.png) |
| ![Touch controls](docs/screenshots/touch.png) | ![Victory](docs/screenshots/victory.png) |

## Tech

- TypeScript (strict) + Canvas 2D raycasting renderer, Vite build, no runtime dependencies.
- Game rules (`src/game/rules.ts`, `floors.ts`), progression (`src/meta/`) and the full simulation (`src/game/run.ts`) are DOM-free and covered by Vitest unit tests.
- Audio is synthesised live with Web Audio (no audio files); all sprites and wall textures are generated procedurally on canvas at startup.
- Adaptive internal resolution on `auto` quality.

## Development

Requires Node 22.12+ (the CI workflow uses Node 24).

```bash
npm install
npm run dev       # local dev server
npm test          # unit tests (Vitest)
npm run build     # type-check + production build into dist/
npm run preview   # serve the production build locally
```

## Deployment (GitHub Pages)

The workflow in `.github/workflows/deploy.yml` runs tests, builds the site and deploys `dist/` to GitHub Pages on every push to `main`.

1. Create a public repository named `relicbound` on GitHub.
2. Push this project to its `main` branch.
3. **Settings → Pages → Build and deployment → Source: GitHub Actions** (the workflow also tries to enable Pages by itself via `configure-pages`).
4. The site is published at `https://<username>.github.io/relicbound/`. The build uses relative asset paths, so it also works from any sub-path or static host.
