// Voice in the page: the real bundle against a real server whose whisper-cli is a fake script. The browser's
// audio (getUserMedia, MediaRecorder, AudioContext) is faked here, as happy-dom has none.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { fireEvent } from '@testing-library/dom';
import { chmodSync, existsSync, mkdirSync, readFileSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempRoot } from './helpers.ts';
import {
  $,
  click,
  must,
  openPage,
  startPlanner,
  state,
  stopPlanner,
  text,
  tick,
  type,
  until,
  type Planner,
} from './fixtures/page.ts';

const tools = tempRoot();
const cli = join(tools, 'whisper-cli');
const log = join(tools, 'whisper.log');
// the server's process inherits it: missing until the test writes the script
process.env.FLOORPLAN_WHISPER = cli;

let planner: Planner;
/** Every getUserMedia's constraints, and what the next one does */
const asked: MediaStreamConstraints[] = [];
let refuse: string | null = null;

function fakeAudio(): void {
  const track = { stop() {}, addEventListener() {} };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      async getUserMedia(constraints: MediaStreamConstraints) {
        asked.push(constraints);
        if (refuse) throw Object.assign(new Error(refuse), { name: refuse });
        return stream;
      },
      async enumerateDevices() {
        return [
          { kind: 'audioinput', deviceId: 'default', label: 'Default - MacBook Pro Microphone' },
          { kind: 'audioinput', deviceId: 'mbp', label: 'MacBook Pro Microphone' },
          { kind: 'audioinput', deviceId: 'airpods', label: 'AirPods Pro' },
          { kind: 'audiooutput', deviceId: 'speakers', label: 'Speakers' },
        ];
      },
      addEventListener() {},
    },
  });
  class FakeRecorder {
    state = 'inactive';
    mimeType = 'audio/webm';
    ondataavailable: ((event: { data: Blob }) => void) | null = null;
    private stops: (() => void)[] = [];
    start() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({ data: new Blob(['audio']) });
      for (const listener of this.stops) listener();
    }
    addEventListener(type: string, listener: () => void) {
      if (type === 'stop') this.stops.push(listener);
    }
  }
  class FakeContext {
    createAnalyser = () => ({ fftSize: 1024, getFloatTimeDomainData: (data: Float32Array) => data.fill(0.05) });
    createMediaStreamSource = () => ({ connect() {} });
    decodeAudioData = async () => ({ duration: 1 });
    close = async () => {};
  }
  class FakeOffline {
    destination = {};
    private length: number;
    constructor(_channels: number, length: number) {
      this.length = length;
    }
    createBufferSource = () => ({ connect() {}, start() {}, buffer: null });
    startRendering = async () => ({ getChannelData: () => new Float32Array(this.length).fill(0.1) });
  }
  Object.assign(globalThis, {
    MediaRecorder: FakeRecorder,
    AudioContext: FakeContext,
    OfflineAudioContext: FakeOffline,
  });
}

/** The fake whisper-cli; with `json`, it also writes -ojf's file, as the real one does */
function writeWhisper(json?: object): void {
  const write = json
    ? `of=""; prev=""; for arg in "$@"; do [ "$prev" = "-of" ] && of="$arg"; prev="$arg"; done\ncat > "$of.json" <<'JSON'\n${JSON.stringify(json)}\nJSON\n`
    : '';
  writeFileSync(cli, `#!/bin/sh\nprintf '%s\\n' "$@" >> "${log}"\n${write}echo " Move the store."\n`);
  chmodSync(cli, 0o755);
}

/** A take Whisper wasn't sure of: “sue stand” and “doc” */
const UNSURE_TAKE = {
  transcription: [
    {
      text: ' Move the sue stand store into the doc.',
      tokens: [
        [' Move', 0.98],
        [' the', 0.99],
        [' sue', 0.31],
        [' stand', 0.44],
        [' store', 0.97],
        [' into', 0.99],
        [' the', 0.99],
        [' doc', 0.41],
        ['.', 0.9],
      ].map(([text, p]) => ({ text, p })),
    },
  ],
};

const mic = () => must('[data-part=mic]');
const message = () => must('[name=message]') as HTMLTextAreaElement;
const runs = (): number => (existsSync(log) ? readFileSync(log, 'utf8').split('\n-f\n').length - 1 : 0);
const press = async (name: string, target: Element = document.body): Promise<void> => {
  fireEvent.keyDown(target, { key: name });
  await tick();
};

beforeAll(async () => {
  planner = await startPlanner();
  await openPage(planner, '?plan=sample');
  fakeAudio();
});
afterAll(() => stopPlanner(planner));

describe('voice', () => {
  test('the mic is dimmed until Whisper is set up; a click opens Integrations, which moves on by itself', async () => {
    await until(() => mic().dataset.state === 'setup', 'the mic waiting for setup');
    await click(mic());
    await until(() => $('[data-part=whisper][data-state=missing]'), 'Integrations at step 1');
    expect(text('[data-part=whisper-state]')).toBe('Step 1 of 3');
    expect(must('[data-step="1"]').dataset.state).toBe('current');
    expect(must('[data-step="1"]').textContent).toContain('brew install whisper-cpp');
    // nothing recorded before Whisper is there
    expect(asked).toHaveLength(0);

    // installed in the terminal: the dialog sees it without being asked
    writeWhisper();
    await until(() => $('[data-part=whisper][data-state=nomodel]'), 'step 2, by itself', 6000);
    expect(must('[data-step="1"]').dataset.state).toBe('done');
    expect(must('[data-step="1"]').textContent).toContain(cli);
    expect(must('[data-step="2"]').textContent).toContain('ggml-large-v3-turbo-q5_0.bin');
    await click('[data-model="ggml-base.en.bin"]');
    expect(must('[data-step="2"]').textContent).toContain('/resolve/main/ggml-base.en.bin');

    // curl writing the file: a download, with progress, not a model yet
    const file = join(planner.home, 'whisper', 'ggml-base.en.bin');
    mkdirSync(join(planner.home, 'whisper'), { recursive: true });
    writeFileSync(file, new Uint8Array(74_000_000));
    await click('[data-part=whisper-check]');
    await until(() => $('[data-part=model-progress]'), 'the progress');
    expect(text('[data-part=model-progress]')).toContain('74 MB of 148 MB · 50%');
    truncateSync(file, 147_964_211);
    await until(() => $('[data-part=whisper][data-state=ready]'), 'ready', 6000);
    expect(text('[data-part=whisper-state]')).toBe('Ready');
    expect(must('[data-step="2"]').textContent).toContain('ggml-base.en.bin · 148 MB');

    await type('#voice-words', 'Zustand\nfloorplan\nzustand');
    const settings = join(planner.home, 'settings.json');
    await until(
      () => existsSync(settings) && JSON.parse(readFileSync(settings, 'utf8')).voiceWords?.length === 2,
      'the words saved',
    );
    expect(JSON.parse(readFileSync(settings, 'utf8')).voiceWords).toEqual(['Zustand', 'floorplan']);
  }, 20_000);

  test('Try it records with the same mic and menu, and shows what Whisper heard with your words marked', async () => {
    const tryMic = () => must('[data-part=try] [data-part=mic]');
    await click(tryMic());
    await until(() => tryMic().dataset.state === 'recording', 'recording');
    expect(must('[data-part=try]').textContent).toContain('recording from MacBook Pro Microphone');
    await click(tryMic());
    await until(() => $('[data-part=try-result]'), 'the result');
    expect(text('[data-part=try-result]')).toContain('Move the store.');
    expect(message().value).toBe('');
    await click('[data-part=integrations-done]');
    await until(() => mic().dataset.state === 'ready', 'the mic ready');

    // opened again, set up: the words box mounts before the dialog shows, and isn't measured at 0px (it couldn't be clicked)
    await click('#integrations');
    await until(() => $('#voice-words'), 'the words box');
    expect(must('#voice-words').style.height).not.toBe('0px');
    await click('[data-part=integrations-done]');
  });

  test('a take goes into the message at the caret when Enter stops it, with the words as the prompt; nothing is sent', async () => {
    await type('[name=message]', 'Please');
    await click(mic());
    await until(() => mic().dataset.state === 'recording', 'recording');
    expect($('[data-part=voice-row]')).not.toBeNull();
    expect(message().readOnly).toBe(true);
    // Enter in the box stops the take; it doesn't send the message
    await press('Enter', message());
    await until(() => message().value === 'Please Move the store.', 'the text in the box');
    expect(message().readOnly).toBe(false);
    expect(readFileSync(log, 'utf8')).toContain('--prompt\nGlossary: Zustand, floorplan.\n');
    expect(state(planner).outbox).toHaveLength(0);
    expect(state(planner).conversation).toHaveLength(0);
    await type('[name=message]', '');
  });

  test('unsure words are marked in the box: a fix is learned, Keep drops the mark, a learned fix shows with Undo; the send says dictated', async () => {
    writeWhisper(UNSURE_TAKE);
    const take = async (expected: string) => {
      await click(mic());
      await until(() => mic().dataset.state === 'recording', 'recording');
      await click(mic());
      await until(() => message().value === expected, 'the take in the box');
    };
    const marks = () => [...document.querySelectorAll<HTMLElement>('[data-part=voice-marks] [data-mark]')];
    const caretAt = async (at: number) => {
      message().setSelectionRange(at, at);
      fireEvent.click(message());
      await tick();
    };
    await take('Move the sue stand store into the doc.');
    expect(marks().map((mark) => [mark.textContent, mark.dataset.kind])).toEqual([
      ['sue stand', 'unsure'],
      ['doc', 'unsure'],
    ]);
    // the layer holds the same text as the box, so the marks sit under their words
    expect(must('[data-part=voice-marks]').textContent).toBe(message().value + '\u200b');

    await caretAt(11);
    await until(() => $('[data-part=mark-row]'), 'the fixes');
    expect(text('[data-part=mark-row]')).toContain('Whisper was 31% sure');
    await click('[data-fix=Zustand]');
    expect(message().value).toBe('Move the Zustand store into the doc.');
    // the other mark moved with its word
    expect(marks().map((mark) => mark.textContent)).toEqual(['doc']);
    const settings = join(planner.home, 'settings.json');
    await until(() => JSON.parse(readFileSync(settings, 'utf8')).voiceRules?.length === 1, 'the fix learned');
    expect(JSON.parse(readFileSync(settings, 'utf8')).voiceRules).toEqual([
      { heard: 'sue stand', word: 'Zustand', undone: 0 },
    ]);

    await caretAt(34);
    await click('[data-part=mark-keep]');
    expect(message().value).toBe('Move the Zustand store into the doc.');
    expect($('[data-part=voice-marks]')).toBeNull();

    await click('[data-part=send]');
    await until(() => state(planner).conversation.length === 1, 'sent');
    expect(state(planner).conversation[0]).toMatchObject({
      message: 'Move the Zustand store into the doc.',
      dictated: true,
    });

    // the next take has the fix already, marked as a rule's, with Undo
    await take('Move the Zustand store into the doc.');
    expect(marks().map((mark) => [mark.textContent, mark.dataset.kind])).toEqual([
      ['Zustand', 'fixed'],
      ['doc', 'unsure'],
    ]);
    await caretAt(10);
    await click('[data-part=mark-undo]');
    expect(message().value).toBe('Move the sue stand store into the doc.');
    await until(() => JSON.parse(readFileSync(settings, 'utf8')).voiceRules[0].undone === 1, 'the undo counted');
    // typing through a mark takes it away
    await type('[name=message]', 'Move the sue stand store into the do.');
    expect($('[data-part=voice-marks]')).toBeNull();
    await type('[name=message]', '');
    writeWhisper();
  });

  test('⌘. starts a take from inside the box without typing, and Esc throws it away before Whisper sees it', async () => {
    const before = runs();
    message().focus();
    fireEvent.keyDown(message(), { key: '.', metaKey: true });
    await tick();
    await until(() => mic().dataset.state === 'recording', 'recording');
    await press('Escape');
    await until(() => mic().dataset.state === 'ready', 'back to ready');
    await Bun.sleep(100);
    expect(runs()).toBe(before);
    expect(message().value).toBe('');
    // plain v is a letter again
    expect(await press('v').then(() => mic().dataset.state)).toBe('ready');
  });

  test('the microphone menu: the system default first and picked; a pick records from it, and is never saved', async () => {
    await click('[data-part=mic-menu]');
    await until(() => $('[data-mic=airpods]'), 'the microphones');
    expect(must('[data-mic=default]').textContent).toContain('System default');
    expect(must('[data-mic=default]').textContent).toContain('MacBook Pro Microphone');
    expect(must('[data-mic=default]').getAttribute('aria-checked')).toBe('true');
    expect($('[data-mic=speakers]')).toBeNull();
    await click('[data-mic=airpods]');
    expect(must('[data-mic=airpods]').getAttribute('aria-checked')).toBe('true');

    await click(mic());
    await until(() => mic().dataset.state === 'recording', 'recording');
    expect((asked.at(-1)!.audio as MediaTrackConstraints).deviceId).toEqual({ exact: 'airpods' });
    // the row doesn't name the mic: the menu does
    expect(must('[data-part=voice-row]').textContent).not.toContain('AirPods Pro');
    await press('Escape');
    expect(readFileSync(join(planner.home, 'settings.json'), 'utf8')).not.toContain('airpods');

    await click('[data-part=mic-menu]');
    await click('[data-mic=default]');
    await click(mic());
    await until(() => mic().dataset.state === 'recording', 'recording');
    expect((asked.at(-1)!.audio as MediaTrackConstraints).deviceId).toBeUndefined();
    await press('Escape');
  });

  test('a blocked microphone says how to allow it', async () => {
    refuse = 'NotAllowedError';
    await click(mic());
    await until(() => $('[data-part=voice-notice]'), 'the notice');
    expect(must('[data-part=voice-notice]').textContent).toContain('blocked');
    expect(mic().dataset.state).toBe('denied');
    refuse = null;
    await click('[data-part=voice-dismiss]');
    expect($('[data-part=voice-notice]')).toBeNull();
  });

  test('switching plans during a take asks first', async () => {
    writeFileSync(join(planner.root, '.floorplan', 'other.html'), '<html><body><main>other</main></body></html>');
    await until(() => $('#plan-other'), 'the other plan');
    await click(mic());
    await until(() => mic().dataset.state === 'recording', 'recording');
    await click('#plan-other');
    await until(() => $('[data-part=confirm][data-kind=voice]'), 'the question');
    expect(location.search).toBe('?plan=sample');
    await click('[data-part=confirm-ok]');
    await until(() => location.search === '?plan=other', 'the other plan open');
    expect(mic().dataset.state).not.toBe('recording');
  });
});
