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

- `?test` is the way to try every fidget: everything is unlocked, a panel lists each fidget (tap one, or use the left/right arrow keys, to jump to it), and nothing is saved, so your real progress is untouched. `?test=dial` opens on a given fidget. "Relock" (`?test&fresh`) starts the throwaway run from zero to try the unlock flow with "+50 spins".
- `?debug` shows the same panel but acts on your real saved progress.
- `?reset` clears saved progress.

Pushing to `main` deploys `dist/` to GitHub Pages via `.github/workflows/deploy.yml` (set Pages source to "GitHub Actions" in the repo settings).

## How it fits together

```
src/
  core/
    app.ts      renderer, camera rig, pointer routing, unlocks, seeds
    types.ts    the FidgetDefinition / FidgetInstance contract
    rotor.ts    grab-drag-flick rotation physics (finger = slipping spring)
    tilt.ts     springy hover/press tilt with spin wobble
    shapes.ts   outlines from SDFs or polar functions, bevelled slabs, rings
    audio.ts    synthesized ticks, chimes and hums (no audio files)
    store.ts    saved progress
  fidgets/
    index.ts    the list of fidgets
    classic.ts  three-lobed spinner (starting fidget)
    dial.ts     detented clicky knob (unlocks after 150 Classic spins)
  ui/hud.ts     counter, name, mute, toasts
```

## Adding a fidget

1. Create `src/fidgets/<name>.ts` exporting a `FidgetDefinition`:
   - `position`: where it sits in the tree, in slots (one slot is 2.6 world units). The tree has no drawn connections, so place children near their parent.
   - `unlock: { after: 'parent-id', spins: N }`: unlocks once the parent has been spun N times.
   - `palette`: background colors the canvas drifts to while it is focused.
   - `create(ctx)`: build a three.js object around the origin facing +z (about 1 unit radius) and return the instance: `update`, `pointerDown/Move/Up`, optional `hover`, `radius`, and `energy()`.
2. Add it to `FIDGETS` in `src/fidgets/index.ts`.

Pointers arrive in the fidget's local plane (world units, y up), with coalesced events for smooth input. Call `ctx.addSpins(n)` whenever it completes a "spin", however your fidget defines one. `Rotor` and `Tilt` cover the common feel; anything else is up to the fidget, including custom shaders or post effects.
