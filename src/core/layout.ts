/**
 * One layout rule for the whole tree, so new fidgets never need hand-placed coordinates.
 *
 * Four branches leave Classic on the diagonals and spiral gently counter-clockwise,
 * about one and a half slots per tier. Side fidgets bud off their main fidget one slot
 * away, turned 60° off the branch so they sit between tiers instead of on top of the next one.
 * Positions are in slots (the app multiplies by its tree spacing).
 */
export type Branch = 'turn' | 'touch' | 'flow' | 'print';

const BASE_ANGLE: Record<Branch, number> = { turn: 51, touch: 141, flow: -39, print: -129 };
/** Which way side fidgets lean off each branch (counter-clockwise = 1). */
const SIDE_LEAN: Record<Branch, 1 | -1> = { turn: 1, touch: 1, flow: 1, print: -1 };

const FIRST_RADIUS = 1.05;
const TIER_STEP = 1.5;
const TWIST = 12;
const SIDE_DIST = 1;
const SIDE_TURN = 60;

/**
 * Where a fidget sits.
 * @param tier 1..6
 * @param side 0 for the tier's main fidget, 1 for its first side fidget, 2 for a second one
 *   (which leans the other way).
 */
export function place(branch: Branch, tier: number, side = 0): [number, number] {
  const a = ((BASE_ANGLE[branch] + (tier - 1) * TWIST) * Math.PI) / 180;
  const r = FIRST_RADIUS + (tier - 1) * TIER_STEP;
  let x = Math.cos(a) * r;
  let y = Math.sin(a) * r;
  if (side) {
    const lean = SIDE_LEAN[branch] * (side === 2 ? -1 : 1);
    const sa = a + (lean * SIDE_TURN * Math.PI) / 180;
    x += Math.cos(sa) * SIDE_DIST;
    y += Math.sin(sa) * SIDE_DIST;
  }
  return [round(x), round(y)];
}

function round(v: number) {
  return Math.round(v * 1000) / 1000;
}

/** Unlock thresholds: a tier's main fidget needs this many spins on its parent; side fidgets need half. */
export const TIER_SPINS = [0, 150, 250, 400, 600, 800, 1000];

export function mainUnlock(after: string, tier: number) {
  return { after, spins: TIER_SPINS[tier] };
}

export function sideUnlock(after: string, tier: number) {
  return { after, spins: TIER_SPINS[tier] / 2 };
}

/** The finale: every listed fidget needs this many spins of its own. */
export function finaleUnlock(after: string[], spins = TIER_SPINS[6]) {
  return { after, spins };
}
