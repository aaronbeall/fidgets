# Developing Fidgets

A website that is just fidgets. A calm canvas, one spinner, a counter. Spin enough and new fidgets grow into the tree around it, each with its own feel.

Static site: Vite + TypeScript + three.js. Progress lives in `localStorage`.

## Run it

```sh
npm install
npm run dev       # http://localhost:5173 (also on your LAN, for testing on a phone)
npm run build     # static output in dist/
```

Handy URL flags:

- `?test` is the way to try every fidget: everything is unlocked, a small panel picks any fidget (the dropdown, the ‹ › buttons, or the left/right arrow keys), and nothing is saved, so your real progress is untouched. `?test=dial` opens on a given fidget. "Relock" (`?test&fresh`) starts the throwaway run from zero to try the unlock flow with "+50 spins".
- `?debug` shows the same panel but acts on your real saved progress.
- `?reset` clears saved progress.

Pushing to `main` deploys `dist/` to GitHub Pages via `.github/workflows/deploy.yml` (set Pages source to "GitHub Actions" in the repo settings).

## How it fits together

```
src/
  core/
    app.ts      renderer, camera rig, pointer routing, unlocks, seeds
    types.ts    the FidgetDefinition / FidgetInstance contract
    layout.ts   where every fidget sits in the tree, and the unlock thresholds per tier
    rotor.ts    grab-drag-flick rotation physics (finger = slipping spring)
    tilt.ts     springy hover/press tilt with spin wobble
    plate.ts    a flat rigid body you slide and twist with fingers (Moiré Slide)
    pbd.ts      position-based particles: the spring mesh and linked bodies (chains, cloth, ribbons)
    heightfield.ts  a grid of heights you paint or sweep into (sand), uploaded as normal + shade maps
    pick.ts     raycast a pointer at parts of a 3D fidget, or onto a tilted plane
    shapes.ts   outlines from SDFs or polar functions, bevelled slabs, rings
    gears.ts    gear outlines and twisted (herringbone) extrusions
    print.ts    3D-printed look: layer lines, raster lines, squished first layer
    post.ts     background gradient, screen effects, soft bloom (only when something glows), adaptive quality
    particles.ts  CPU particles in fixed substeps drawn as one Points call (glitter, sparks)
    trails.ts   fading ribbons that follow a moving point (pen lines, comet tails)
    holo.ts     spectrum colours, diffraction-grating shader patch, rainbow halo texture
    glow.ts     shared soft round texture for additive glow sprites (flames, flashes)
    audio.ts    synthesized ticks, pops, rings and hums (no audio files)
    store.ts    saved progress
  fidgets/
    index.ts    the list of fidgets, tier by tier
    <name>.ts   one file per fidget
  ui/hud.ts     counter, name, mute, toasts
```

### The tree

The lineup has four branches, each built around one kind of hand motion, climbing six tiers
from calm geometry to fidgets that bend the whole screen: Turn (up and right), Touch (up and left),
Flow (down and right) and Print (down and left). `place(branch, tier, side)` in `core/layout.ts`
gives every fidget its spot, so the tree spirals out from Classic without hand-placed coordinates.
A tier's main fidget unlocks at `TIER_SPINS[tier]` spins of the one before it (150, 250, 400, 600,
800, 1000); its side fidgets need half that on the main fidget (`mainUnlock` / `sideUnlock`).
The finale, Supernova, has several parents (`unlock.after` takes a list, see `finaleUnlock`): its
seed shows once all of them are unlocked, fills with their average progress, and opens when each
one has its own `spins`.

### What counts as a spin

Each fidget reports spins in its own unit, tuned so that a minute of steady play earns roughly
40 to 150 spins whatever you are playing with (Classic is the yardstick). `addSpins` accepts
fractions. Current units:

| Fidget | 1 spin |
| --- | --- |
| Classic, Dial, Gear Ring | 1 turn |
| Ring Stack | 1 turn of any ring |
| Bubble Pop | 3 pops |
| Worry Stone | about one small rubbing circle (2.2 units of rubbing) |
| Bead Loop | 1 lap of the strand (average over all beads) |
| Moiré Slide | 1 turn of the top plate |
| Cradle | 4 clacks |
| Link Chain | 1 loop of the held end around the chain |
| Gyro Top | 5 rotations of the top |
| Wood Lathe | 1 turn (plus 5 for each finished piece) |
| Jelly | 2 big wobbles |
| Sequin Pad | 60 sequins flipped |
| Sand Garden | 1 rake circle around the tray, or 1 turn of the tray |
| Silk Ribbon | 1 loop of the held point around the ribbon |
| Chainmail | 3 units dragged, plus 1 per big fling |
| Flexi Snake | 1 full turn of its heading (a coil) |
| Holo Disc, Disco Ball, Prism, Kaleidoscope, Lithophane | 1 turn |
| Glitter Globe | 1 big back-and-forth shake (scaled by how hard), taps 0.1 |
| Spirograph | 1 lap of the wheel around the ring |
| Silk Dragon | uncurling and coiling back up (1.5 turns of total joint bend) |
| Hue Wheel, Vortex | 1 turn |
| Ripple Pond | 3 taps (or one tap's worth for each 0.8 units stirred) |
| Ferrofluid | 1 hold-and-release (scaled by how fully the spikes stood) |
| Liquid Chrome | 1 split plus 1 merge (each counts half) |
| Lava Lamp | 3 blob cycles (a blob going from the bottom to the top) |
| Twist Vase | 1 turn of spin plus twist |
| Gyroid | 1 turn of tumbling |
| Flint Wheel, Glow Filament | 1 turn |
| Fire Poi | 1 loop of the poi round the hand (averaged over both) |
| Plasma Globe | 1.5 s of fingertip contact (per finger) |
| Frost Pane | 3% of the window's frost regrown |
| Comet | 1 orbit of the planet |
| Aurora | 1 full sweep across the sky band (80% of its width) |
| Hot End | 1 unit of extruded path (about one hand-sized loop) |
| Black Hole, Fractal Dial | 1 turn |
| Reality Peel | 1 peel (past half a unit) snapped back |
| Glitch Button | 1 press |
| Echo | 1 loop of the orb around the centre |
| Hyperspace | 1 jump |
| Endless Chain | 15 links printed |
| Spaghetti | 2.5 for gathering a whole mess, 0.5 when the print rebuilds |
| Supernova | 1 burst: 3 when fully charged, at least 1.5 for a part charge |

Check pacing in Node before shipping a fidget: drive it with a scripted gesture and count.

## Adding a fidget

1. Create `src/fidgets/<name>.ts` exporting a `FidgetDefinition`:
   - `position`: where it sits in the tree, in slots (one slot is 2.6 world units). Use `place(branch, tier, side)`.
   - `unlock: { after: 'parent-id', spins: N }`: unlocks once the parent has been spun N times. Use `mainUnlock` / `sideUnlock`.
   - `palette`: background colors the canvas drifts to while it is focused.
   - `create(ctx)`: build a three.js object around the origin facing +z (about 1 unit radius) and return the instance: `update`, `pointerDown/Move/Up`, optional `hover`, `radius`, `energy()`, and optional `glow()` (0..1, how much bloom it wants; only colours brighter than white bloom).
2. Add it to `FIDGETS` in `src/fidgets/index.ts`.

Pointers arrive in the fidget's local plane (world units, y up), with coalesced events for smooth input. Each pointer also carries its camera `ray`, so 3D fidgets can pick parts precisely (`core/pick.ts`). Call `ctx.addSpins(n)` whenever it completes a "spin", however your fidget defines one. Anything that reaches across the screen (light beams, spilled glow, projected flecks) should only run at full strength while `ctx.isFocused()`, and soften when `ctx.reducedMotion` is set. `ctx.renderer` is there for fidgets that draw into a render target (Kaleidoscope).

From tier 4 on, a fidget can bend the whole screen: return a `screen` effect (see `ScreenEffect` in `core/types.ts`), a GLSL snippet that reads the rendered frame and writes a new colour, with helpers to work in the fidget's own world units. The app runs the strongest nearby one (normally the focused fidget's) between the scene and bloom, scaled by its `amount()` and softened for reduced motion; at 0 it costs nothing. Ramp `amount()` with `ctx.isFocused()` so effects fade in and out rather than switching. `Rotor` and `Tilt` cover the common feel; anything else is up to the fidget, including custom shaders or post effects.

Tier 6 fidgets reach further:

- `ctx.world.disturb({ pull, spin, reach })`, called every frame you want it, leans the other fidgets toward (or, with a negative `pull`, away from) this one and spins them; they spring back with a little overshoot when the calls stop, and spin winds down to a whole turn. `ctx.world.neighbors()` lists the other fidgets relative to this one, for things that collide with the tree (Endless Chain). Only disturb the world while focused.
- A `ScreenEffect` with `feedback: true` also gets `tPrev`, its own output from the previous frame (`uPrevValid` is 0 on the first frame), for video-feedback trails (Echo). Make per-frame decay and zoom depend on `dt` so they look the same at any frame rate.
- `claims(x, y)` lets the focused fidget take presses on parts that have spread beyond its `radius` (chain links, strands), even where another fidget is nearer.

## Testing physics in Node

Headless Chromium renders through SwiftShader at a few frames per second, so timing screenshots
says little about feel. Physics classes (`Rotor`, `Plate`, `Particles`, and sims like `CradleSim`
or `BeadStrand`) have no DOM dependency; run them, or a whole fidget with a stub context, with
Node's type stripping (`node --experimental-transform-types`) plus a tiny resolve hook that adds
`.ts` to extensionless imports.
