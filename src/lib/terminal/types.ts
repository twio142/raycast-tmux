/** What the extension needs from a terminal emulator. Implement this to swap in another one. */
export interface Terminal {
  /** Display name, used in action titles and error messages. */
  readonly name: string
  /** Bring the terminal to the front, launching it if it isn't running. */
  open: () => Promise<void>
  /** Open a new terminal window that runs `argv` (argv[0] is an absolute path). */
  run: (argv: string[]) => Promise<void>
}
