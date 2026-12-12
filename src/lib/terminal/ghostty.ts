import type { Terminal } from './types';
import { run } from '../exec';

const APP = 'Ghostty';

async function openApp(args: string[]): Promise<void> {
  try {
    await run('/usr/bin/open', args);
  } catch (err) {
    throw new Error(`Couldn't open ${APP}: ${err instanceof Error
      ? err.message
      : String(err)}`);
  }
}

export const ghostty: Terminal = {
  name: APP,
  open: () => openApp(['-a', APP]),
  // `-n` starts a new instance so the arguments aren't dropped when Ghostty is already running.
  run: argv => openApp(['-na', APP, '--args', '-e', ...argv]),
};
