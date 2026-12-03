import type { FidgetDefinition } from '../core/types';
import { classic } from './classic';
import { dial } from './dial';

/**
 * Every fidget in the tree. The first one with no `unlock` is the starting fidget.
 * To add a new one: create a file in this folder exporting a FidgetDefinition,
 * give it a `position` and an `unlock` rule, and list it here.
 */
export const FIDGETS: FidgetDefinition[] = [classic, dial];
