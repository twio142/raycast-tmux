import type { Terminal } from './types';
import { ghostty } from './ghostty';

export type { Terminal } from './types';

/** The terminal used to attach to sessions and to restore. Change this line to swap terminals. */
export const terminal: Terminal = ghostty;
