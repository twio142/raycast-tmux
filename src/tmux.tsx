import type {
  Image,
} from '@raycast/api';
import type {
  Item,
  Pane,
  Session,
  Window,
} from './lib/tmux';
import {
  Action,
  ActionPanel,
  Alert,
  closeMainWindow,
  Color,
  confirmAlert,
  Icon,
  Keyboard,
  List,
  showToast,
  Toast,
} from '@raycast/api';
import { useCallback, useEffect, useState } from 'react';
import { terminal } from './lib/terminal';
import {
  capturePane,
  detach,
  kill,
  lastSnapshot,
  listSessions,
  open,
  replaceHome,
  restore,
  select,
  storeSessions,
} from './lib/tmux';

type Filter = 'all' | Item['kind'];

const id = (item: Item) => `${item.kind}:${item.target}`;

function errorMessage(err: unknown): string {
  return err instanceof Error
    ? err.message
    : String(err);
}

function formatDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatSnapshot(d: Date): string {
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  const day = new Date(d);
  day.setHours(0, 0, 0, 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diff = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  if (diff === 0)
    return `${time}, Today`;
  if (diff === 1)
    return `${time}, Yesterday`;
  return `${time}, ${d.getDate()} ${d.toLocaleString('en', { month: 'long' })}`;
}

// Titles follow the Alfred workflow's tmux.go: status glyph, [target], command. Its SF Symbols
// glyphs don't render in Raycast's font, so the status uses plain Unicode (● ○ —); counts, dates
// and the marked flag are accessories.

function status(item: { active: boolean, overallActive: boolean }): string {
  if (item.overallActive)
    return '●';
  if (item.active)
    return '○';
  return '—';
}

function paneTitle(p: Pane): string {
  return `${status(p)} [${p.target}]  ⏵  ${p.command}`;
}

function windowTitle(w: Window): string {
  return `${status(w)} [${w.target}]  ${w.name}`;
}

function sessionTitle(s: Session): string {
  return `${s.attached ? '●' : '—'} [${s.target}]`;
}

function markedAccessory(item: { marked: boolean }): List.Item.Accessory[] {
  return item.marked
    ? [
        { icon: Icon.Bookmark, tooltip: 'Marked' },
      ]
    : [];
}

function sessionAccessories(s: Session): List.Item.Accessory[] {
  return [
    s.attached
      ? { icon: Icon.Clock, text: `${formatDate(s.created)} ~`, tooltip: 'Created' }
      : { icon: Icon.Clock, text: `~ ${formatDate(s.activity)}`, tooltip: 'Last activity' },
    {
      icon: Icon.AppWindow,
      text: String(s.windows.length),
      tooltip: 'Windows',
    },
  ];
}

function windowAccessories(w: Window): List.Item.Accessory[] {
  return [
    ...markedAccessory(w),
    {
      icon: Icon.AppWindowSidebarLeft,
      text: String(w.panes.length),
      tooltip: 'Panes',
    },
  ];
}

/** "/Applications/Ghostty.app" → "Ghostty" */
function appName(app: string): string {
  return app.replace(/\/+$/, '').split('/').pop()!.replace(/\.app$/, '');
}

/** As in the workflow: the terminal app the session is attached in, a remote icon over SSH, else a plain icon. */
function sessionIcon(s: Session): Image.ImageLike {
  if (s.client?.remote)
    return Icon.Globe;
  if (s.client?.app)
    return { fileIcon: s.client.app };
  return Icon.Terminal;
}

/** Fence pane contents so backticks inside can't close the block. */
function codeBlock(text: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map(m => m.length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}\n${text}\n${fence}`;
}

async function withToast(title: string, fn: () => Promise<unknown>, done?: string): Promise<boolean> {
  const toast = await showToast({ style: Toast.Style.Animated, title });
  try {
    await fn();
    if (done) {
      toast.style = Toast.Style.Success;
      toast.title = done;
    } else {
      await toast.hide();
    }
    return true;
  } catch (err) {
    toast.style = Toast.Style.Failure;
    toast.title = 'Failed';
    toast.message = errorMessage(err);
    return false;
  }
}

export default function Command() {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>('all');
  const [showPreview, setShowPreview] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previews, setPreviews] = useState<Record<string, string>>({});

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setSessions(await listSessions());
      setError(undefined);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  // Capture only the selected pane, and only while the preview is shown.
  useEffect(() => {
    if (!showPreview || !selectedId?.startsWith('pane:'))
      return;
    const target = selectedId.slice('pane:'.length);
    let cancelled = false;
    const timer = setTimeout(() => {
      capturePane(target)
        .then(text => !cancelled && setPreviews(p => ({ ...p, [target]: text })))
        .catch(err => !cancelled && setPreviews(p => ({ ...p, [target]: `Couldn't capture pane: ${errorMessage(err)}` })));
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [showPreview, selectedId]);

  const run = async (title: string, fn: () => Promise<unknown>, opts: { close?: boolean, done?: string } = {}) => {
    const ok = await withToast(title, fn, opts.done);
    if (ok && opts.close)
      await closeMainWindow();
    else await reload();
  };

  const confirmKill = async (item: Item, label: string) => {
    const ok = await confirmAlert({
      title: `Kill ${label}?`,
      message: item.target,
      primaryAction: { title: 'Kill', style: Alert.ActionStyle.Destructive },
    });
    if (ok)
      await run(`Killing ${label}…`, () => kill(item), { done: `Killed ${item.target}` });
  };

  const commonActions = (copy: string) => (
    <ActionPanel.Section>
      <Action.CopyToClipboard title="Copy Target" content={copy} shortcut={Keyboard.Shortcut.Common.Copy} />
      <Action
        title="Store Sessions"
        icon={Icon.SaveDocument}
        shortcut={{
          modifiers: ['cmd', 'shift'],
          key: 's',
        }}
        onAction={() => run('Storing sessions…', storeSessions, { done: 'Sessions stored' })}
      />
      <Action
        title={showPreview ? 'Hide Preview' : 'Show Preview'}
        icon={Icon.Sidebar}
        shortcut={Keyboard.Shortcut.Common.ToggleQuickLook}
        onAction={() => setShowPreview(v => !v)}
      />
      <Action title="Refresh" icon={Icon.ArrowClockwise} shortcut={Keyboard.Shortcut.Common.Refresh} onAction={reload} />
    </ActionPanel.Section>
  );

  const sessionItem = (s: Session) => (
    <List.Item
      key={id(s)}
      id={id(s)}
      icon={sessionIcon(s)}
      title={sessionTitle(s)}
      accessories={sessionAccessories(s)}
      subtitle={`${s.windows.map(w => `${w.index}:${w.name}`).join(' | ')}`}
      keywords={[
        '.s',
        s.attached ? '.a' : '.i',
        s.name,
        ...s.windows.map(w => w.name),
      ]}
      detail={(
        <List.Item.Detail
          markdown={`# ${s.name}\n\n${replaceHome(s.path)}\n\n${s.windows.map(w => `- ${w.index}: ${w.name}`).join('\n')}`}
        />
      )}
      actions={(
        <ActionPanel>
          <ActionPanel.Section>
            <Action
              title={s.client?.app
                ? `Switch to ${appName(s.client.app)}`
                : `Attach in ${terminal.name}`}
              icon={Icon.Terminal}
              onAction={() => run(s.client?.app ? 'Switching…' : 'Attaching…', () => open(s), { close: true })}
            />
            {s.attached && (
              <Action
                title="Detach Session"
                icon={Icon.Eject}
                shortcut={{
                  modifiers: ['cmd'],
                  key: 'd',
                }}
                onAction={() => run('Detaching…', () => detach(s), { done: `Detached ${s.name}` })}
              />
            )}
            <Action
              title="Kill Session"
              icon={Icon.Trash}
              style={Action.Style.Destructive}
              shortcut={Keyboard.Shortcut.Common.Remove}
              onAction={() => confirmKill(s, 'session')}
            />
          </ActionPanel.Section>
          {commonActions(s.target)}
        </ActionPanel>
      )}
    />
  );

  const windowItem = (w: Window, s: Session) => (
    <List.Item
      key={id(w)}
      id={id(w)}
      icon={Icon.AppWindow}
      title={windowTitle(w)}
      accessories={windowAccessories(w)}
      subtitle={`${w.panes.map(p => `${p.index}:${p.command}`).join(' | ')}`}
      keywords={[
        '.w',
        w.active ? '.a' : '.i',
        w.name,
        ...w.panes.map(p => p.command),
      ]}
      detail={(
        <List.Item.Detail
          markdown={`# ${w.target}\n\n${w.panes.map(p => `- ${p.index}: ${p.command} (${replaceHome(p.path)})`).join('\n')}`}
        />
      )}
      actions={(
        <ActionPanel>
          <ActionPanel.Section>
            <Action
              title={s.client?.app
                ? 'Select Window'
                : `Select Window in ${terminal.name}`}
              icon={Icon.AppWindow}
              onAction={() => run('Selecting…', () => select(w, s), { close: true })}
            />
            <Action
              title="Kill Window"
              icon={Icon.Trash}
              style={Action.Style.Destructive}
              shortcut={Keyboard.Shortcut.Common.Remove}
              onAction={() => confirmKill(w, 'window')}
            />
          </ActionPanel.Section>
          {commonActions(w.target)}
        </ActionPanel>
      )}
    />
  );

  const paneItem = (p: Pane, s: Session) => (
    <List.Item
      key={id(p)}
      id={id(p)}
      icon={Icon.AppWindowSidebarLeft}
      title={paneTitle(p)}
      accessories={markedAccessory(p)}
      subtitle={`${replaceHome(p.path)}`}
      keywords={[
        '.p',
        p.active ? '.a' : '.i',
        p.command,
        replaceHome(p.path),
      ]}
      detail={(
        <List.Item.Detail
          isLoading={previews[p.target] === undefined}
          markdown={previews[p.target] === undefined
            ? ''
            : codeBlock(previews[p.target])}
        />
      )}
      actions={(
        <ActionPanel>
          <ActionPanel.Section>
            <Action
              title={s.client?.app
                ? 'Select Pane'
                : `Select Pane in ${terminal.name}`}
              icon={Icon.Terminal}
              onAction={() => run('Selecting…', () => select(p, s), { close: true })}
            />
            <Action
              title="Kill Pane"
              icon={Icon.Trash}
              style={Action.Style.Destructive}
              shortcut={Keyboard.Shortcut.Common.Remove}
              onAction={() => confirmKill(p, 'pane')}
            />
          </ActionPanel.Section>
          {commonActions(p.target)}
        </ActionPanel>
      )}
    />
  );

  const show = (kind: Item['kind']) => filter === 'all' || filter === kind;
  const snapshot = !loading && !error && sessions.length === 0
    ? lastSnapshot()
    : undefined;

  return (
    <List
      isLoading={loading}
      isShowingDetail={showPreview && sessions.length > 0}
      // Keep the lone restore / error item visible while typing.
      filtering={sessions.length > 0}
      searchBarPlaceholder={!loading && !error && sessions.length === 0
        ? 'No tmux session found'
        : 'Search sessions, windows and panes'}
      onSelectionChange={setSelectedId}
      searchBarAccessory={(
        <List.Dropdown tooltip="Show" storeValue onChange={v => setFilter(v as Filter)}>
          <List.Dropdown.Item title="All" value="all" />
          <List.Dropdown.Item title="Sessions" value="session" />
          <List.Dropdown.Item title="Windows" value="window" />
          <List.Dropdown.Item title="Panes" value="pane" />
        </List.Dropdown>
      )}
    >
      {/* Real items, not List.EmptyView: an empty view's actions can't be run. */}
      {!loading && error && (
        <List.Item
          id="error"
          icon={{ source: Icon.Warning, tintColor: Color.Red }}
          title="Couldn't list tmux sessions"
          subtitle={error}
          actions={(
            <ActionPanel>
              <Action title="Refresh" icon={Icon.ArrowClockwise} onAction={reload} />
            </ActionPanel>
          )}
        />
      )}
      {snapshot && (
        <List.Item
          id="restore"
          icon={Icon.ArrowCounterClockwise}
          title="Restore"
          subtitle={`Last snapshot at ${formatSnapshot(snapshot)}`}
          actions={(
            <ActionPanel>
              <Action
                title="Restore Sessions"
                icon={Icon.ArrowCounterClockwise}
                onAction={() => run('Restoring…', restore, { close: true })}
              />
              <Action title="Refresh" icon={Icon.ArrowClockwise} onAction={reload} />
            </ActionPanel>
          )}
        />
      )}
      {sessions.map(s => (
        <List.Section key={s.name} title={s.name}>
          {show('session') && sessionItem(s)}
          {s.windows.flatMap(w => [
            show('window') && windowItem(w, s),
            ...w.panes.map(p => show('pane') && paneItem(p, s)),
          ])}
        </List.Section>
      ))}
    </List>
  );
}
