// What the server, the page, the plan's SDK and the CLI say to each other. Browser code imports
// these with `import type` only.
import type { ThemeSwatch } from './theme.ts';

/** A decision the plan declares with `<fieldset data-decision="id">`, as the SDK reads it. */
export type Decision = {
  id: string;
  title: string;
  /** `choice`: radios, `multi`: checkboxes, `text`: a textarea or text input */
  kind: 'choice' | 'multi' | 'text';
  options: { value: string; label: string; hint?: string }[];
  /** `data-required`: no safe default to build on, so Build it waits for the reader's answer */
  required?: true;
};

/** A decision's answer: one value (`choice`, `text`) or several (`multi`). */
export type Answer = string | string[];
/** Answers by decision id. The reader's: a decision is answered only once they pick (the plan's own pre-picks are `defaults`). */
export type Answers = Record<string, Answer>;

/** What a comment points at in the plan. */
export type Target = {
  /** a CSS selector the SDK can find the element by again; null when the comment is on the whole plan */
  selector: string | null;
  /** the element's nearest heading or its own short text, so the agent and reader know where it is */
  label: string;
  /** the selected text, when the comment is on a selection */
  quote: string | null;
};

/** `dictated`: some of its text came from voice, so it may hold a mishearing */
export type Comment = { id: string; target: Target; text: string; at: string; dictated?: true };

export type SendKind = 'feedback' | 'build' | 'end';

/** One send from the page, as `listen` hands it to the agent. */
export type Delivery = {
  id: string;
  kind: SendKind;
  revision: number;
  decisions: Decision[];
  answers: Answers;
  /** what the plan pre-picks: its recommendation, never the reader's answer */
  defaults: Answers;
  comments: Comment[];
  message: string;
  /** some of the message came from voice */
  dictated?: true;
  at: string;
};

/** A decision as a send carried it, for the chat; `free`: the reader's own text (a `text` decision), kept as typed. */
export type Decided = { id: string; title: string; answer: string; free?: boolean };

export type ConversationEntry =
  | {
      from: 'user';
      kind: SendKind;
      at: string;
      /** what the send carried, so the chat can show it */
      revision: number;
      decided: Decided[];
      comments: Comment[];
      message: string;
      dictated?: true;
    }
  | { from: 'agent'; text: string; revision: number; at: string };

/** draft: never sent; open: talked about; built: Build it pressed; ended: closed by the reader or the agent */
export type PlanStatus = 'draft' | 'open' | 'built' | 'ended';

/** What's kept on disk for a plan, beside it in `.floorplan/<name>/state.json`. */
export type PlanState = {
  version: 1;
  status: PlanStatus;
  /** the last snapshot's number; 0 before the first */
  revision: number;
  decisions: Decision[];
  answers: Answers;
  /** the answers as the last send carried them: Send counts only what changed since */
  sentAnswers: Answers;
  defaults: Answers;
  /** comments queued in the page, not sent yet */
  queue: Comment[];
  /** sends `listen` hasn't handed to an agent yet, oldest first */
  outbox: Delivery[];
  conversation: ConversationEntry[];
  /** when `listen` last handed a send (not an end) to an agent; a reply clears it. Meanwhile the agent is working. */
  taken: string | null;
  /** the Live mocks setting when `open` last ran: the guide the agent loaded; null before that */
  guideLiveMocks: boolean | null;
};

export type PlanSummary = {
  name: string;
  /** an agent is waiting in `listen` on it (the server knows; false when read from disk) */
  listening: boolean;
  /** see PlanState.taken: an agent may be working on it */
  taken: string | null;
  status: PlanStatus;
  revision: number;
  modified: string;
};

/** `GET /api/plans/:name`'s answer: what the page shows for the open plan. */
export type PlanView = {
  name: string;
  /** repo-relative, `/`-separated */
  file: string;
  state: PlanState;
  /** an agent is waiting in `listen` on this plan right now */
  listening: boolean;
  /** the newest mtime (ms) in its `<name>.assets/`, 0 without one: a change reloads the frame (store.ts assetsStamp) */
  assets: number;
};

/** `GET /api/stamp[?since=<stamp>]`: changes whenever anything the page shows does; `since` holds it until then. */
export type Stamp = {
  stamp: string;
  /** the page's bundle; from source it's rebuilt when its files change, and a page on an older one reloads */
  build: string;
  /** A newer release's x.y.z, for the ⋯ menu; null when there's none or checks are off (cli/updateCheck.ts) */
  update: string | null;
};

/** Messages between the page and the SDK in the plan's frame (postMessage, both ways). */
export type FromSdk =
  | { type: 'ready'; decisions: Decision[]; answers: Answers }
  /** `init` is applied and painted (theme, picks, marks, scroll): the page may show this frame now */
  | { type: 'painted' }
  /** `changed`: the decisions the reader just changed; the others in `answers` may be the plan's defaults */
  | { type: 'answers'; answers: Answers; changed: string[] }
  | { type: 'pick'; target: Target }
  | { type: 'scroll'; y: number }
  /** how many blocks the plan marked as changed since the previous revision */
  | { type: 'changes'; count: number }
  /** a page key pressed while the plan had focus (keys.ts); `mod`: with ⌘ or Ctrl */
  | { type: 'key'; key: string; mod: boolean }
  /** how long one of the SDK's steps took, for the timings (page/timings.ts posts it) */
  | { type: 'timing'; name: string; ms: number; detail?: string }
  /** a pin clicked: its queued comment opens in the page's composer */
  | { type: 'comment-edit'; id: string };

/** A queued comment as its pin shows it in the plan: numbered as in the composer's list */
export type Pin = { id: string; n: number; selector: string; label: string; text: string };

export type ToSdk =
  | {
      type: 'init';
      answers: Answers;
      readOnly: boolean;
      commenting: boolean;
      scrollY: number;
      /** the previous revision's file, and the file as it is now: changes are read file to file */
      previous: string | null;
      current: string | null;
      theme: ThemeSwatch;
    }
  /** the reader answered in the drawer: the plan's inputs follow */
  | { type: 'answers'; answers: Answers }
  /** the reader picked another theme, or the system switched light and dark */
  | { type: 'theme'; theme: ThemeSwatch }
  | { type: 'commenting'; on: boolean }
  | { type: 'reveal'; selector: string }
  /** the reader stepped to the `index`th changed block */
  | { type: 'step'; index: number }
  /** the queued comments, as pins beside their blocks; `editing`: the one open in the composer, ringed */
  | { type: 'comments'; pins: Pin[]; editing: string | null };

/** What a clear covers: the plan the tab shows, or every one there is (shared by `floorplan clear` and the page). */
export type ClearScope = 'this' | 'all';

/** What a clear would remove, or did. */
export type ClearPlan = {
  /** in the kind's own unit (a plan, a timing) */
  count: number;
  /** repo-relative, `/`-separated; `~/…` for what's in floorplan's home */
  paths: string[];
};

/** `GET /api/clear`: one kind of saved data, with what each scope it offers would remove. */
export type ClearKindInfo = {
  id: string;
  label: string;
  /** what one of `count` is: singular and plural */
  unit: [string, string];
  plans: Partial<Record<ClearScope, ClearPlan>>;
  /** what clearing it would interrupt now, said beside it */
  warning: string | null;
};

/** Whisper's setup, as the Integrations dialog shows it (cli/whisper.ts): found fresh on every ask */
export type WhisperStatus = {
  /** missing: no whisper-cli · nomodel: no model in `dir` · ready: both */
  state: 'missing' | 'nomodel' | 'ready';
  /** whisper-cli's path, when found */
  cli: string | null;
  /** Its version, from Homebrew's Cellar path; null when it can't be told */
  version: string | null;
  /** Where models go, as the reader would type it (`~/.floorplan/whisper`) */
  dir: string;
  models: { file: string; bytes: number }[];
  /** A known model still being written (curl in the terminal): not used until it's whole */
  downloading: { file: string; bytes: number; of: number } | null;
  /** The model a recording uses */
  model: string | null;
};

/** The integrations' setup: Whisper's only, for now */
export type Integrations = { whisper: WhisperStatus };
