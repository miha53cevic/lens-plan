// The page's one state, read with `usePlanner(selector)`. Changed only by actions.ts.
import { create } from 'zustand';
import { DEFAULT_SETTINGS, type Settings } from '../shared/settings.ts';
import type {
  Answers,
  ClearKindInfo,
  Decision,
  PlanSummary,
  PlanView,
  Target,
  WhisperStatus,
} from '../shared/types.ts';
import type { Mic } from './voice/recorder.ts';

export type Pick = { target: Target; text: string };
export type DrawerTab = 'chat' | 'decisions';

/** Which of the composer's boxes a take goes into; try: Integrations' Try it, which only shows it */
export type VoiceTarget = 'message' | 'pick' | 'edit' | 'try';
/** A composer box a take goes into */
export type VoiceBox = Exclude<VoiceTarget, 'try'>;
/**
 * A span of the last take in its box: a word Whisper wasn't sure of (`p`), or one a learned rule changed
 * (`heard`: what it wrote there). Offsets into the box's text; they move with edits, and go with an edit through them.
 */
export type VoiceMark = {
  id: number;
  start: number;
  end: number;
  kind: 'unsure' | 'fixed';
  p?: number;
  heard?: string;
};
export type VoiceState = {
  /** starting: waiting for the mic (the browser's prompt) · recording · transcribing: Whisper has it */
  phase: 'idle' | 'starting' | 'recording' | 'transcribing';
  target: VoiceTarget;
  /** Where in the box the text goes */
  caret: number;
  /** When recording started (ms), for the timer */
  startedAt: number;
  /** The microphone picked for this tab; null: the system default. Never saved */
  deviceId: string | null;
  /** A line under the box: what went wrong, or what happened to the take */
  notice: { text: string; retry?: boolean; setup?: boolean } | null;
  /** The mic can't be had: blocked by the browser or macOS, or there's none */
  blocked: 'denied' | 'missing' | null;
};

export type PageState = {
  /** Every plan in the repository, for the plan menu */
  plans: PlanSummary[];
  /** The open plan's name: one tab is one plan */
  name: string | null;
  view: PlanView | null;
  /** The open plan's decisions, as its SDK read them (the stored ones until it has) */
  decisions: Decision[];
  /** The open plan's SDK has reported its decisions: a refresh keeps them then, even none */
  decisionsRead: boolean;
  /** The reader's answers: a decision is answered only once they pick */
  answers: Answers;
  /** What the plan pre-picks: its recommendation */
  defaults: Answers;
  commenting: boolean;
  pick: Pick | null;
  message: string;
  /** A send is on its way: the send buttons wait */
  busy: boolean;
  /** What the last request to the server failed with; null when it went through */
  error: string | null;
  /** The server stopped answering */
  gone: boolean;
  settings: Settings;
  /** The confirm dialog that's open; voice: throw a take away to switch to `pendingPlan` */
  confirm: 'build' | 'end' | 'voice' | null;
  /** The plan to switch to once a take in progress is thrown away */
  pendingPlan: string | null;
  voice: VoiceState;
  /** The microphones, for the mic's menu (names are empty until the mic is allowed once) */
  mics: Mic[];
  /** What the system default is now, when the browser says */
  defaultMic: string;
  /** Whisper's setup, as last asked (cli/whisper.ts); null before the first answer */
  whisper: WhisperStatus | null;
  /** ⋯ → Integrations… is open */
  integrationsOpen: boolean;
  /** Try it's last transcript, and how long it took from stop to text */
  tryResult: { text: string; ms: number; unsure: string[] } | null;
  /** The last take's marks, in the box it went into; null once sent, closed or a new take starts */
  marks: { box: VoiceBox; list: VoiceMark[] } | null;
  /** The mark whose fixes show in the toolbar */
  openMark: number | null;
  /** The boxes a take went into since they were last sent or closed: they go with `dictated: true` */
  dictated: Partial<Record<VoiceBox, true>>;
  /** The queued comment being rewritten, and its text so far */
  editing: { id: string; text: string } | null;
  /** The drawer's side: shown when it's open (settings.railOpen), and the one it opens on */
  drawerTab: DrawerTab;
  /** Agent replies that came while the chat wasn't open: the dock's peek shows the latest; 0 once seen or dismissed */
  unseenReplies: number;
  /** The dock's tray of queued comments is expanded (it starts folded) */
  trayOpen: boolean;
  /** The agent replied while this browser tab wasn't in front: the tab's title is marked */
  tabUnseen: boolean;
  /**
   * What the plan's frame marked as changed since the previous revision, and which of them the
   * reader stepped to (-1: none yet). Null until the frame says; comes again with every load.
   */
  changes: { count: number; at: number } | null;
  /** The plans have been asked for once: until then the pane waits rather than saying there are none */
  loaded: boolean;
  /** The key (`PlanFrame`'s) of the last plan frame whose SDK said ready: a newer frame stays hidden until it does */
  frameReady: string | null;
  /** The ? list of keys is open */
  keysOpen: boolean;
  /** The Clear saved data dialog is open, with what each kind holds as it opened (`opened`: a fresh pick each time) */
  clearInfo: { kinds: ClearKindInfo[]; opened: number } | null;
  /** A newer floorplan's x.y.z, from the server's daily check: the ⋯ menu's dot and first item */
  newRelease: string | null;
};

export const initialState = (settings: Settings = DEFAULT_SETTINGS): PageState => ({
  plans: [],
  name: null,
  view: null,
  decisions: [],
  decisionsRead: false,
  answers: {},
  defaults: {},
  commenting: true,
  pick: null,
  message: '',
  busy: false,
  error: null,
  gone: false,
  settings,
  confirm: null,
  pendingPlan: null,
  voice: {
    phase: 'idle',
    target: 'message',
    caret: 0,
    startedAt: 0,
    deviceId: null,
    notice: null,
    blocked: null,
  },
  mics: [],
  defaultMic: '',
  whisper: null,
  integrationsOpen: false,
  tryResult: null,
  marks: null,
  openMark: null,
  dictated: {},
  editing: null,
  drawerTab: 'chat',
  unseenReplies: 0,
  trayOpen: false,
  tabUnseen: false,
  changes: null,
  loaded: false,
  frameReady: null,
  newRelease: null,
  keysOpen: false,
  clearInfo: null,
});

export const usePlanner = create<PageState>(() => initialState());
export const getState = usePlanner.getState;
export const update = usePlanner.setState;
