// The page's settings, per machine (~/.floorplan/settings.json): the theme, and the drawer's state
// and width (`railOpen`/`railWidth`: the names from when it was a rail, kept so saved files still read). Pure: the page bundles this file for the limits and defaults.
import { DEFAULT_THEME, isThemeName } from './theme.ts';
import { cleanRules, cleanWords, isModelFile, type VoiceRule } from './voice.ts';

export type Settings = {
  theme: string;
  /** The drawer (Chat or Decisions) is open */
  railOpen: boolean;
  /** The drawer's width */
  railWidth: number;
  /** The page's size in percent, one of UI_ZOOMS: the whole page zoomed, the plan too */
  uiZoom: number;
  /** Steps' times go to ~/.floorplan/timings.jsonl (cli/timings.ts); on unless turned off here */
  timings: boolean;
  /** Plans' mocks mount the project's real components first (`floorplan guide` prints that paragraph) */
  liveMocks: boolean;
  /** Once a day the binary asks GitHub whether a newer release is out, and the ⋯ menu says so (cli/updateCheck.ts) */
  updateCheck: boolean;
  /** The composer is folded into the agent's tab, out of the plan's way (h, or a click on the tab) */
  dockFolded: boolean;
  /** Voice's word list (⋯ → Integrations): handed to Whisper with every recording, as its prompt */
  voiceWords: string[];
  /** Fixes the reader picked on doubtful words (“sue stand” → Zustand): applied to later takes by the server */
  voiceRules: VoiceRule[];
  /** Which model in ~/.floorplan/whisper/ Whisper uses, when there are several; null: the only or the largest */
  whisperModel: string | null;
};

// the drawer's limits (lens's Ask rail's)
export const DRAWER_WIDTH = { min: 280, max: 720 };

/** A width within the drawer's limits, in whole px: the one place they're applied. */
export const clampDrawerWidth = (width: number): number =>
  Math.round(Math.min(DRAWER_WIDTH.max, Math.max(DRAWER_WIDTH.min, width)));

/** lens's UI size steps, in percent: the browser's own (lens's cli-app/zoom.ts) */
export const UI_ZOOMS = [80, 90, 100, 110, 125, 150];

export const DEFAULT_SETTINGS: Settings = {
  theme: DEFAULT_THEME,
  // the plan full width until the reader opens the drawer
  railOpen: false,
  railWidth: 340,
  uiZoom: 100,
  timings: true,
  liveMocks: false,
  updateCheck: true,
  dockFolded: false,
  voiceWords: [],
  voiceRules: [],
  whisperModel: null,
};

/** The zoom a step away, staying within the steps; the default for a zoom that isn't one. */
export function steppedZoom(zoom: number, delta: number): number {
  const at = UI_ZOOMS.indexOf(zoom);
  if (at < 0) return DEFAULT_SETTINGS.uiZoom;
  return UI_ZOOMS[Math.max(0, Math.min(UI_ZOOMS.length - 1, at + delta))]!;
}

/**
 * The fields of `input` that are valid settings, an out-of-range width clamped. Anything else is
 * dropped (a theme lens doesn't have, a field from an older planner), so a hand-edited file or a bad
 * request never breaks the page.
 */
export function parseSettings(input: unknown): Partial<Settings> {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const out: Partial<Settings> = {};
  if (typeof raw.theme === 'string' && isThemeName(raw.theme)) out.theme = raw.theme;
  if (typeof raw.railOpen === 'boolean') out.railOpen = raw.railOpen;
  if (typeof raw.railWidth === 'number' && Number.isFinite(raw.railWidth))
    out.railWidth = clampDrawerWidth(raw.railWidth);
  if (typeof raw.uiZoom === 'number' && UI_ZOOMS.includes(raw.uiZoom)) out.uiZoom = raw.uiZoom;
  if (typeof raw.timings === 'boolean') out.timings = raw.timings;
  if (typeof raw.liveMocks === 'boolean') out.liveMocks = raw.liveMocks;
  if (typeof raw.updateCheck === 'boolean') out.updateCheck = raw.updateCheck;
  if (typeof raw.dockFolded === 'boolean') out.dockFolded = raw.dockFolded;
  if (Array.isArray(raw.voiceWords)) out.voiceWords = cleanWords(raw.voiceWords);
  if (Array.isArray(raw.voiceRules)) out.voiceRules = cleanRules(raw.voiceRules);
  if (raw.whisperModel === null || isModelFile(raw.whisperModel)) out.whisperModel = raw.whisperModel;
  return out;
}
