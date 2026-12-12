import fs from 'fs';
import os from 'os';
import path from 'path';
import { getPreferenceValues } from '@raycast/api';
import { ExecError, run } from './exec';
import { terminal } from './terminal';

// ---------- Types ----------

export interface Client {
  /** The `.app` bundle the client runs in, if any. */
  app?: string
  /** Attached over SSH. */
  remote: boolean
}

export interface Pane {
  kind: 'pane'
  session: string
  windowIndex: number
  index: number
  target: string
  active: boolean
  /** Active pane of the active window of an attached session. */
  overallActive: boolean
  command: string
  path: string
  marked: boolean
}

export interface Window {
  kind: 'window'
  session: string
  index: number
  target: string
  /** The active pane's current command (as in the Alfred workflow). */
  name: string
  active: boolean
  overallActive: boolean
  marked: boolean
  panes: Pane[]
}

export interface Session {
  kind: 'session'
  name: string
  target: string
  attached: boolean
  created: Date
  activity: Date
  path: string
  client?: Client
  windows: Window[]
}

export type Item = Session | Window | Pane;

// ---------- Paths ----------

const TMUX_CANDIDATES = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'];

function home(): string {
  return process.env.HOME || os.homedir();
}

function expandHome(p: string): string {
  return p === '~' || p.startsWith('~/')
    ? path.join(home(), p.slice(1))
    : p;
}

function isExecutable(p: string): boolean {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function tmuxBin(): string {
  const { tmuxPath } = getPreferenceValues<{ tmuxPath?: string }>();
  if (tmuxPath?.trim())
    return expandHome(tmuxPath.trim());
  const found = TMUX_CANDIDATES.find(isExecutable);
  if (!found)
    throw new Error('tmux not found. Set its path in the extension preferences.');
  return found;
}

function tmuxConfigDir(): string {
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home(), '.config'), 'tmux');
}

function resurrectDir(): string {
  return path.join(tmuxConfigDir(), 'plugins', 'tmux-resurrect', 'scripts');
}

function snapshotLink(): string {
  return path.join(process.env.XDG_DATA_HOME || path.join(home(), '.local', 'share'), 'tmux', 'resurrect', 'last');
}

export function replaceHome(p: string): string {
  const h = home();
  return p === h || p.startsWith(`${h}/`)
    ? `~${p.slice(h.length)}`
    : p;
}

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

// ---------- Commands ----------

/**
 * Run tmux. `-u` forces UTF-8: without a UTF-8 locale (Raycast sets no LANG) tmux replaces
 * tabs and non-ASCII characters in `-F` output with `_`.
 */
export function tmux(...args: string[]): Promise<string> {
  return run(tmuxBin(), ['-u', ...args]);
}

function isNoServer(err: unknown): boolean {
  return err instanceof ExecError && /no server running|error connecting to/i.test(err.stderr);
}

const PANE_FIELDS = [
  'session_name',
  'session_attached',
  'session_created',
  'session_activity',
  'session_path',
  'window_index',
  'window_active',
  'window_marked_flag',
  'pane_index',
  'pane_active',
  'pane_current_command',
  'pane_current_path',
  'pane_marked',
] as const;

type Row = Record<(typeof PANE_FIELDS)[number], string>;

function lines(out: string): string[] {
  return out.split('\n').filter(l => l.length > 0);
}

/** List every session with its windows and panes, sorted by session name, then window and pane number. */
export async function listSessions(): Promise<Session[]> {
  let out: string;
  try {
    out = await tmux('list-panes', '-a', '-F', PANE_FIELDS.map(f => `#{${f}}`).join('\t'));
  } catch (err) {
    if (isNoServer(err))
      return [];
    throw err;
  }

  const sessions = new Map<string, Session>();
  for (const line of lines(out)) {
    const parts = line.split('\t');
    const row = Object.fromEntries(PANE_FIELDS.map((f, i) => [f, parts[i] ?? ''])) as Row;

    let session = sessions.get(row.session_name);
    if (!session) {
      session = {
        kind: 'session',
        name: row.session_name,
        target: row.session_name,
        attached: Number(row.session_attached) > 0,
        created: new Date(Number(row.session_created) * 1000),
        activity: new Date(Number(row.session_activity) * 1000),
        path: row.session_path,
        windows: [],
      };
      sessions.set(session.name, session);
    }

    const windowIndex = Number(row.window_index);
    let window = session.windows.find(w => w.index === windowIndex);
    if (!window) {
      window = {
        kind: 'window',
        session: session.name,
        index: windowIndex,
        target: `${session.name}:${windowIndex}`,
        name: '',
        active: row.window_active === '1',
        overallActive: session.attached && row.window_active === '1',
        marked: row.window_marked_flag === '1',
        panes: [],
      };
      session.windows.push(window);
    }

    const pane: Pane = {
      kind: 'pane',
      session: session.name,
      windowIndex,
      index: Number(row.pane_index),
      target: `${window.target}.${row.pane_index}`,
      active: row.pane_active === '1',
      overallActive: window.overallActive && row.pane_active === '1',
      command: row.pane_current_command,
      path: row.pane_current_path,
      marked: row.pane_marked === '1',
    };
    window.panes.push(pane);
    if (pane.active)
      window.name = pane.command;
  }

  const result = [
    ...sessions.values(),
  ].sort((a, b) => a.name.localeCompare(b.name));
  for (const s of result) {
    s.windows.sort((a, b) => a.index - b.index);
    for (const w of s.windows) w.panes.sort((a, b) => a.index - b.index);
  }
  await attachClients(result);
  return result;
}

/**
 * For each attached session, find the app its (first) client runs in by walking up the
 * process tree from the client to the ancestor just below launchd.
 */
async function attachClients(sessions: Session[]): Promise<void> {
  if (!sessions.some(s => s.attached))
    return;

  const clientPid = new Map<string, number>();
  for (const line of lines(await tmux('list-clients', '-F', '#{client_session}\t#{client_pid}'))) {
    const [name, pid] = line.split('\t');
    if (!clientPid.has(name))
      clientPid.set(name, Number(pid));
  }

  const procs = new Map<number, { ppid: number, comm: string }>();
  for (const line of lines(await run('/bin/ps', ['-axo', 'pid=,ppid=,comm=']))) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\S.*)$/);
    if (m) {
      procs.set(Number(m[1]), {
        ppid: Number(m[2]),
        comm: m[3],
      });
    }
  }

  for (const s of sessions) {
    const start = clientPid.get(s.name);
    if (!s.attached || start === undefined)
      continue;
    let comm = '';
    let pid: number | undefined = procs.get(start)?.ppid;
    while (pid && pid !== 1) {
      const p = procs.get(pid);
      if (!p)
        break;
      comm = p.comm;
      pid = p.ppid;
    }
    const app = comm.match(/^(.*?\.app)(\/|$)/)?.[1];
    s.client = {
      app,
      remote: /^sshd\b/.test(path.basename(comm)),
    };
  }
}

/** The last ~58 lines of a pane's contents, with trailing blank lines removed. */
export async function capturePane(target: string, maxLines = 58): Promise<string> {
  const out = await tmux('capture-pane', '-p', '-S', '0', '-E', '-', '-t', target);
  const all = out.replace(/\s+$/, '').split('\n');
  return all.slice(-maxLines).join('\n');
}

export function kill(item: Item): Promise<string> {
  const cmd = { session: 'kill-session', window: 'kill-window', pane: 'kill-pane' }[item.kind];
  return tmux(cmd, '-t', item.target);
}

export function detach(session: Session): Promise<string> {
  return tmux('detach-client', '-s', session.target);
}

/** Open a new terminal window attached to `session`. */
export function attach(session: string): Promise<void> {
  return terminal.run([
    tmuxBin(),
    '-u',
    'attach',
    '-t',
    session,
  ]);
}

/**
 * Select a window or pane. If its session is attached, bring the client's app to the front;
 * otherwise attach to the session in a new terminal window.
 */
export async function select(item: Window | Pane, session: Session): Promise<void> {
  const windowTarget = item.kind === 'pane'
    ? `${item.session}:${item.windowIndex}`
    : item.target;
  await tmux('select-window', '-t', windowTarget);
  if (item.kind === 'pane')
    await tmux('select-pane', '-t', item.target);

  await open(session);
}

/**
 * Bring the terminal app the session is attached in to the front. If it's detached, or only
 * attached over SSH (no local app), attach it in a new terminal window instead.
 */
export async function open(session: Session): Promise<void> {
  if (session.client?.app)
    await run('/usr/bin/open', ['-a', session.client.app]);
  else await attach(session.target);
}

/** Run `store-sessions.sh`, or tmux-resurrect's `save.sh` if it doesn't exist, inside the tmux server's environment. */
export function storeSessions(): Promise<string> {
  const store = path.join(tmuxConfigDir(), 'scripts', 'store-sessions.sh');
  const script = isExecutable(store)
    ? store
    : path.join(resurrectDir(), 'save.sh');
  return run(tmuxBin(), [
    '-u',
    'run-shell',
    shellQuote(script),
  ], 60_000);
}

/** Time of the last tmux-resurrect snapshot, or undefined if there is none. */
export function lastSnapshot(): Date | undefined {
  let file: string;
  try {
    file = fs.realpathSync(snapshotLink());
  } catch {
    return undefined;
  }
  const m = path.basename(file).match(/(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})\.txt$/);
  if (!m)
    return undefined;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  return new Date(y, mo - 1, d, h, mi, s);
}

/** Open the terminal (which starts tmux), wait for the server, then run tmux-resurrect's restore. */
export async function restore(): Promise<void> {
  await terminal.open();
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      await tmux('has-session');
      break;
    } catch {
      if (Date.now() > deadline)
        throw new Error(`No tmux server started after opening ${terminal.name}.`);
      await new Promise(r => setTimeout(r, 200));
    }
  }
  await run(tmuxBin(), [
    '-u',
    'run-shell',
    shellQuote(path.join(resurrectDir(), 'restore.sh')),
  ], 60_000);
}
