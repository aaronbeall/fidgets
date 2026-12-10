import type { FidgetDefinition } from '../core/types';
import { classic } from './classic';
import { dial } from './dial';
import { ringStack } from './ring-stack';
import { bubblePop } from './bubble-pop';
import { worryStone } from './worry-stone';
import { beadLoop } from './bead-loop';
import { moireSlide } from './moire-slide';
import { cradle } from './cradle';
import { gearRing } from './gear-ring';
import { linkChain } from './link-chain';
import { gyroTop } from './gyro-top';
import { woodLathe } from './wood-lathe';
import { jelly } from './jelly';
import { sequinPad } from './sequin-pad';
import { sandGarden } from './sand-garden';
import { silkRibbon } from './silk-ribbon';
import { chainmail } from './chainmail';
import { flexiSnake } from './flexi-snake';
import { holoDisc } from './holo-disc';
import { discoBall } from './disco-ball';
import { glitterGlobe } from './glitter-globe';
import { prism } from './prism';
import { spirograph } from './spirograph';
import { kaleidoscope } from './kaleidoscope';
import { silkDragon } from './silk-dragon';
import { lithophane } from './lithophane';
import { hueWheel } from './hue-wheel';
import { vortex } from './vortex';
import { twistVase } from './twist-vase';
import { gyroid } from './gyroid';
import { flintWheel } from './flint-wheel';
import { firePoi } from './fire-poi';
import { plasmaGlobe } from './plasma-globe';
import { frostPane } from './frost-pane';
import { comet } from './comet';
import { aurora } from './aurora';
import { hotEnd } from './hot-end';
import { glowFilament } from './glow-filament';
import { blackHole } from './black-hole';
import { fractalDial } from './fractal-dial';
import { realityPeel } from './reality-peel';
import { glitchButton } from './glitch-button';
import { echo } from './echo';
import { hyperspace } from './hyperspace';
import { endlessChain } from './endless-chain';
import { spaghetti } from './spaghetti';
import { supernova } from './supernova';
import { ripplePond } from './ripple-pond';
import { ferrofluid } from './ferrofluid';
import { liquidChrome } from './liquid-chrome';
import { lavaLamp } from './lava-lamp';

/**
 * Every fidget in the tree. The first one with no `unlock` is the starting fidget.
 * To add a new one: create a file in this folder exporting a FidgetDefinition,
 * give it a `position` (see core/layout.ts) and an `unlock` rule, and list it here.
 * Order here is the order of the test panel: tier by tier, Turn, Touch, Flow, Print.
 */
export const FIDGETS: FidgetDefinition[] = [
  classic,
  // Tier 1: calm geometry
  dial,
  ringStack,
  bubblePop,
  worryStone,
  beadLoop,
  moireSlide,
  cradle,
  gearRing,
  linkChain,
  // Tier 2: tactile materials
  gyroTop,
  woodLathe,
  jelly,
  sequinPad,
  sandGarden,
  silkRibbon,
  chainmail,
  flexiSnake,
  // Tier 3: light and dazzle
  holoDisc,
  discoBall,
  glitterGlobe,
  prism,
  spirograph,
  kaleidoscope,
  silkDragon,
  lithophane,
  // Tier 4: shader warps and colour
  hueWheel,
  vortex,
  ripplePond,
  ferrofluid,
  liquidChrome,
  lavaLamp,
  twistVase,
  gyroid,
  // Tier 5: elemental
  flintWheel,
  firePoi,
  plasmaGlobe,
  frostPane,
  comet,
  aurora,
  hotEnd,
  glowFilament,
  // Tier 6: unhinged
  blackHole,
  fractalDial,
  realityPeel,
  glitchButton,
  echo,
  hyperspace,
  endlessChain,
  spaghetti,
  // Finale
  supernova,
];
