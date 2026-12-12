# Tmux

Browse and control tmux sessions, windows and panes from Raycast or Tinycast.

## Install

```sh
npm install
npm run build
```

Raycast picks up the build directly (or run `npm run dev`). In Tinycast, go to Settings → Extensions → Install from Raycast, and reinstall after every build.

## Use

Run **Tmux Manager**. Each session gets its own section listing the session, its windows and their panes. Use the dropdown on the right of the search bar to show only sessions, windows or panes.

Status in front of each target:

- `●` active, in an attached session
- `○` active within its window or session, but not the one you're looking at
- `—` inactive

Typing `.s`, `.w`, `.p` (type) or `.a`, `.i` (active, inactive) also filters.

## Actions

| Key | Session                                                       | Window / Pane                                                |
| --- | ------------------------------------------------------------- | ------------------------------------------------------------ |
| ↵   | Switch to the terminal it's attached in, or attach in Ghostty | Select it, then switch to its terminal, or attach in Ghostty |
| ⌘D  | Detach (when attached)                                        |                                                              |
| ⌃X  | Kill (asks first)                                             | Kill (asks first)                                            |
| ⌘Y  | Toggle preview (pane contents)                                | Toggle preview                                               |
| ⌘⇧C | Copy target                                                   | Copy target                                                  |
| ⌘⇧S | Store sessions                                                | Store sessions                                               |
| ⌘R  | Refresh                                                       | Refresh                                                      |

With no sessions running, ↵ restores the last tmux-resurrect snapshot.

## Store and restore

- Store runs tmux-resurrect's `save.sh` if it doesn't exist, inside the tmux server's environment.
- Restore opens Ghostty, waits for tmux to start, then runs tmux-resurrect's `restore.sh`.

## Settings

- **tmux Path**: leave empty to use the first of `/opt/homebrew/bin/tmux`, `/usr/local/bin/tmux`, `/usr/bin/tmux`.

## Using another terminal

Ghostty is hardcoded. To swap it, implement the `Terminal` interface in `src/lib/terminal/types.ts` (`open()` and `run(argv)`) and point `src/lib/terminal/index.ts` at it.
