# Fidgets

Static site (Vite + TS + three.js). See docs/DEVELOPING.md for structure and how to add a fidget.

- Feel is the priority: keep physics in fixed substeps (see `core/rotor.ts`), never tie motion to frame rate.
- Every fidget must work with mouse and touch; test at phone width (390x844) and desktop.
- `npm run build` runs the type check; keep it clean.
- Headless Chromium renders via SwiftShader at ~5 fps, so verify physics in Node (`node file.ts` with type stripping) rather than by timing screenshots.
