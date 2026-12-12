// Voice in the composer: record a take into the open box, have the server's Whisper transcribe it, and put
// the text in at the caret. It's never sent on its own. The microphone picked is this tab's only.
import { cleanWords, insertAt, learnRule, undoRule, type Fixed, type Unsure } from '../../shared/voice.ts';
import { errorOf } from '../../shared/text.ts';
import type { Integrations, WhisperStatus } from '../../shared/types.ts';
import { api, closed, saveSettings, setEditText, setMessage, setPickText } from '../actions.ts';
import {
  getState,
  update,
  type PageState,
  type VoiceBox,
  type VoiceMark,
  type VoiceState,
  type VoiceTarget,
} from '../store.ts';
import { addTiming } from '../timings.ts';
import { listMics, micError, startRecording, type Recording, type Take } from './recorder.ts';

/** A take stops and is transcribed by itself at 5 minutes (~9.6 MB of WAV) */
export const MAX_SECONDS = 300;
/** Shorter than this, it was a slip of the finger */
const MIN_SECONDS = 0.4;

let recording: Recording | null = null;
/** The last take that didn't come back, for Try again; dropped once one does or a new one starts */
let lastTake: Take | null = null;
let capTimer: ReturnType<typeof setTimeout> | undefined;
/** Bumped when a take is thrown away: a transcription still on its way is then ignored */
let generation = 0;

const levelListeners = new Set<(level: number) => void>();
/** The meter's feed: 0–1, about 30 times a second while recording */
export function onLevel(listener: (level: number) => void): () => void {
  levelListeners.add(listener);
  return () => levelListeners.delete(listener);
}

const setVoice = (change: Partial<VoiceState>): void => update((state) => ({ voice: { ...state.voice, ...change } }));

/** A take is being recorded or transcribed: the page doesn't reload or switch plans under it */
export const voiceBusy = (state: PageState): boolean => state.voice.phase !== 'idle';

// ---- Whisper's setup and the Integrations dialog ----

export async function loadWhisper(): Promise<WhisperStatus | null> {
  try {
    const { whisper } = await api<Integrations>('GET', '/api/integrations');
    update({ whisper });
    return whisper;
  } catch {
    return null;
  }
}

export function openIntegrations(): void {
  update({ integrationsOpen: true });
  void loadWhisper();
}

/** Closing it (Done, ×, Esc) throws away a Try it take still on */
export function closeIntegrations(): void {
  const { voice } = getState();
  if (voice.target === 'try' && voice.phase !== 'idle') cancelVoice();
  update({ integrationsOpen: false, tryResult: null });
}

export async function pickModel(whisperModel: string): Promise<void> {
  await saveSettings({ whisperModel });
  await loadWhisper();
}

// ---- microphones ----

export async function refreshMics(): Promise<void> {
  const { mics, defaultLabel } = await listMics().catch(() => ({ mics: [], defaultLabel: '' }));
  update({ mics, defaultMic: defaultLabel });
}

/** null: the system default */
export const pickMic = (deviceId: string | null): void => setVoice({ deviceId, notice: null });

// ---- a take ----

const BOX: Record<VoiceBox, string> = { message: 'message', pick: 'pick-text', edit: 'edit-text' };

function targetNow(state: PageState): VoiceBox {
  return state.editing ? 'edit' : state.pick ? 'pick' : 'message';
}

function textOf(state: PageState, target: VoiceBox): string {
  if (target === 'edit') return state.editing?.text ?? '';
  if (target === 'pick') return state.pick?.text ?? '';
  return state.message;
}

function setTextOf(target: VoiceBox, text: string): void {
  if (target === 'edit') setEditText(text);
  else if (target === 'pick') setPickText(text);
  else setMessage(text);
}

/** The mic button and ⌘.: starts a take (into the composer's open box, or Try it's), or stops one and transcribes it */
export async function toggleVoice(target?: VoiceTarget): Promise<void> {
  const { phase } = getState().voice;
  if (phase === 'idle') await startVoice(target);
  else if (phase === 'recording') await stopVoice();
}

export async function startVoice(asked?: VoiceTarget): Promise<void> {
  const state = getState();
  const target = asked ?? targetNow(state);
  if (voiceBusy(state) || (target !== 'try' && closed(state.view))) return;
  // asked fresh: a model installed a moment ago counts
  const whisper = state.whisper?.state === 'ready' ? state.whisper : await loadWhisper();
  if (whisper?.state !== 'ready') return openIntegrations();
  let caret = 0;
  if (target !== 'try') {
    const box = document.querySelector<HTMLTextAreaElement>(`[name=${BOX[target]}]`);
    const text = textOf(getState(), target);
    caret = box && document.activeElement === box ? box.selectionEnd : text.length;
  } else update({ tryResult: null });
  let { deviceId } = getState().voice;
  let notice: VoiceState['notice'] = null;
  if (deviceId) {
    await refreshMics();
    const mic = getState().mics.find((item) => item.id === deviceId);
    if (!mic) {
      notice = { text: 'That microphone is gone: using the system default.' };
      deviceId = null;
    }
  }
  lastTake = null;
  // a new take: the last one's marks are done with
  update({ marks: null, openMark: null });
  setVoice({ phase: 'starting', target, caret, deviceId, notice });
  const askedAt = performance.now();
  const mine = ++generation;
  try {
    const started = await startRecording(
      deviceId,
      (level) => levelListeners.forEach((listener) => listener(level)),
      () => void stopVoice(true),
    );
    // thrown away while the browser asked
    if (mine !== generation) return started.cancel();
    recording = started;
  } catch (error) {
    const { text: message, blocked } = micError(error);
    setVoice({ phase: 'idle', notice: { text: message }, blocked });
    return;
  }
  addTiming({ side: 'page', name: 'voice.permission', ms: performance.now() - askedAt });
  setVoice({ phase: 'recording', startedAt: Date.now(), blocked: null });
  // the names show once the mic is allowed
  void refreshMics();
  capTimer = setTimeout(() => void stopVoice(), MAX_SECONDS * 1000);
}

/** Stops and transcribes; `ended`: the device went away mid-take */
export async function stopVoice(ended = false): Promise<void> {
  if (getState().voice.phase !== 'recording' || !recording) return;
  clearTimeout(capTimer);
  const take = recording;
  recording = null;
  const mine = generation;
  setVoice({ phase: 'transcribing' });
  let result: Take;
  const encodeStart = performance.now();
  try {
    result = await take.stop();
  } catch {
    if (mine === generation) setVoice({ phase: 'idle', notice: { text: "The recording couldn't be read." } });
    return;
  }
  addTiming({
    side: 'page',
    name: 'voice.encode',
    ms: performance.now() - encodeStart,
    detail: `${result.seconds.toFixed(1)} s`,
  });
  if (mine !== generation) return;
  if (result.seconds < MIN_SECONDS || !result.heard) {
    const text =
      result.seconds < MIN_SECONDS ? 'Too short. Hold on a moment longer.' : 'Nothing heard. Is the mic muted?';
    setVoice({ phase: 'idle', notice: { text } });
    return;
  }
  await transcribe(result, ended ? 'The microphone went away: what it heard is in.' : null);
}

async function transcribe(take: Take, after: string | null): Promise<void> {
  const mine = generation;
  const sent = performance.now();
  setVoice({ phase: 'transcribing', notice: null });
  try {
    const response = await fetch('/api/voice/transcribe', {
      method: 'POST',
      headers: { 'x-planner': '1', 'content-type': 'audio/wav' },
      body: take.wav,
    });
    if (mine !== generation) return;
    if (response.status === 409) {
      setVoice({ phase: 'idle', notice: { text: "Whisper isn't set up.", setup: true } });
      openIntegrations();
      return;
    }
    if (!response.ok) throw new Error(await errorOf(response));
    const {
      text,
      unsure = [],
      fixed = [],
    } = (await response.json()) as { text: string; unsure?: Unsure[]; fixed?: Fixed[] };
    if (mine !== generation) return;
    lastTake = null;
    if (!text) {
      setVoice({ phase: 'idle', notice: { text: 'Nothing heard.' } });
      return;
    }
    if (getState().voice.target === 'try') {
      update({
        tryResult: {
          text,
          ms: performance.now() - sent,
          unsure: unsure.map((mark) => text.slice(mark.start, mark.end)),
        },
      });
      setVoice({ phase: 'idle', notice: null });
      return;
    }
    const moved = insertTranscript(text, unsure, fixed);
    setVoice({
      phase: 'idle',
      notice: moved
        ? { text: 'Your comment box closed, so this went into the message.' }
        : after
          ? { text: after }
          : null,
    });
  } catch (error) {
    if (mine !== generation) return;
    lastTake = take;
    setVoice({
      phase: 'idle',
      notice: { text: `Transcription failed: ${error instanceof Error ? error.message : String(error)}`, retry: true },
    });
  }
}

/** Try again, with the take that failed */
export function retryVoice(): void {
  if (lastTake && !voiceBusy(getState())) void transcribe(lastTake, null);
}

/** Esc: the take is thrown away, recording or transcribing */
export function cancelVoice(): void {
  generation++;
  clearTimeout(capTimer);
  recording?.cancel();
  recording = null;
  setVoice({ phase: 'idle', notice: null });
}

export const dismissVoiceNotice = (): void => setVoice({ notice: null });

/** Into the box it was for, at its caret; that box gone, at the end of the message. Whether it moved. */
function insertTranscript(transcript: string, unsure: Unsure[], fixed: Fixed[]): boolean {
  const state = getState();
  let { caret } = state.voice;
  let target = state.voice.target as VoiceBox;
  const gone = (target === 'pick' && !state.pick) || (target === 'edit' && !state.editing);
  if (gone) {
    target = 'message';
    caret = state.message.length;
  }
  const { text, caret: at, start } = insertAt(textOf(state, target), caret, transcript);
  setTextOf(target, text);
  const list: VoiceMark[] = [
    ...unsure.map((mark) => ({ kind: 'unsure' as const, start: mark.start, end: mark.end, p: mark.p })),
    ...fixed.map((mark) => ({ kind: 'fixed' as const, start: mark.start, end: mark.end, heard: mark.heard })),
  ]
    .sort((a, b) => a.start - b.start)
    .map((mark) => ({ ...mark, id: ++markIds, start: mark.start + start, end: mark.end + start }));
  update((now) => ({
    marks: list.length ? { box: target, list } : null,
    openMark: null,
    dictated: { ...now.dictated, [target]: true },
  }));
  // the box is the one on screen again once the message mode is back
  requestAnimationFrame(() => {
    const box = document.querySelector<HTMLTextAreaElement>(`[name=${BOX[target]}]`);
    if (!box) return;
    box.focus();
    box.setSelectionRange(at, at);
  });
  return gone;
}

// ---- the take's marks: what Whisper wasn't sure of, and what a rule changed ----

let markIds = 0;

const markOf = (id: number): VoiceMark | undefined => getState().marks?.list.find((mark) => mark.id === id);

/** A click or the caret in a marked word: its fixes show in the toolbar; null closes them */
export const openMark = (id: number | null): void => {
  if (getState().openMark !== id) update({ openMark: id });
};

/** The caret moved in a box: inside a mark opens it, outside closes the one open */
export function caretAt(box: VoiceBox, at: number): void {
  const { marks } = getState();
  if (marks?.box !== box) return;
  openMark(marks.list.find((mark) => at >= mark.start && at <= mark.end)?.id ?? null);
}

function dropMark(id: number): void {
  update((state) => {
    if (!state.marks) return {};
    const list = state.marks.list.filter((mark) => mark.id !== id);
    return { marks: list.length ? { ...state.marks, list } : null, openMark: null };
  });
}

/** The marked words replaced by `word` in its box, the cursor after it */
function replaceMark(mark: VoiceMark, word: string): void {
  const { marks } = getState();
  if (!marks) return;
  const box = marks.box;
  const before = textOf(getState(), box);
  dropMark(mark.id);
  setTextOf(box, before.slice(0, mark.start) + word + before.slice(mark.end));
  const at = mark.start + word.length;
  requestAnimationFrame(() => {
    const element = document.querySelector<HTMLTextAreaElement>(`[name=${BOX[box]}]`);
    element?.focus();
    element?.setSelectionRange(at, at);
  });
}

/** The marked text, as it stands in its box */
export function markText(mark: VoiceMark): string {
  const { marks } = getState();
  return marks ? textOf(getState(), marks.box).slice(mark.start, mark.end) : '';
}

/** A fix picked: in the text, and learned, so the next take has it already */
export function fixMark(id: number, word: string): void {
  const mark = markOf(id);
  if (!mark) return;
  const heard = markText(mark);
  replaceMark(mark, word);
  void saveSettings({ voiceRules: learnRule(getState().settings.voiceRules, heard, word) });
}

/** It was right */
export const keepMark = (id: number): void => dropMark(id);

/** It was right, and Whisper should know it: into the word list */
export function addMarkWord(id: number): void {
  const mark = markOf(id);
  if (!mark) return;
  const word = markText(mark);
  dropMark(id);
  void saveSettings({ voiceWords: cleanWords([...getState().settings.voiceWords, word]) });
}

/** A rule's change taken back: what Whisper wrote, and the rule counts one more undo */
export function undoFix(id: number): void {
  const mark = markOf(id);
  if (!mark?.heard) return;
  replaceMark(mark, mark.heard);
  void saveSettings({ voiceRules: undoRule(getState().settings.voiceRules, mark.heard) });
}
