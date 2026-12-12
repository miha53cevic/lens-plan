// The planner's keyboard shortcuts, as lens's viewer has them: single keys while no text field has
// focus. The page takes them (page/keys.ts), the SDK passes them up from the plan's frame, and the
// ? dialog lists them. A new key goes here and in page/keys.ts.

/** The single keys the page takes when no text field has focus */
export const PAGE_KEYS = ['1', '2', '[', ']', 'c', 'n', 'N', 'm', 'h', '?'];

/** Dictation's key, with ⌘ or Ctrl: a modifier combo, so it works while typing in a box (as ⌘↵ does) */
export const VOICE_KEY = '.';

export type KeyHelp = { action: string; keys: string[]; hint?: string };

/** The ? dialog's rows */
export const KEY_HELP: KeyHelp[] = [
  { action: 'Chat', keys: ['1'], hint: 'again closes it' },
  { action: 'Decisions', keys: ['2'], hint: 'again closes it' },
  { action: "Close the agent's reply, then the drawer", keys: ['Esc'], hint: 'when no comment is being written' },
  { action: 'Drawer narrower / wider', keys: ['[', ']'] },
  { action: 'Comment on or off', keys: ['c'] },
  { action: 'Next change', keys: ['n'], hint: 'since the last revision' },
  { action: 'Previous change', keys: ['⇧N'] },
  { action: 'Write to the agent', keys: ['m'] },
  { action: 'Fold the composer away, or back', keys: ['h'] },
  {
    action: 'Dictate, or stop and transcribe',
    keys: ['⌘.', 'Ctrl .'],
    hint: 'works while typing; Enter stops too, Esc throws the take away',
  },
  { action: 'Send', keys: ['⌘↵', 'Ctrl ↵'], hint: 'from anywhere, a comment being written included' },
  { action: 'Leave a box, drop a new comment or an edit', keys: ['Esc'] },
  { action: 'These keys', keys: ['?'] },
];
