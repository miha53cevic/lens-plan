// Voice's routes against a fake whisper-cli (FLOORPLAN_WHISPER): a script that prints text (or writes -ojf's JSON),
// sleeps or fails.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { rememberedPort, rememberPort } from '../src/cli/ports.ts';
import { startServer, type PlannerServer } from '../src/cli/server.ts';
import { saveSettings } from '../src/cli/settings.ts';
import { setBaseTimeout, setDictionary, sweepTmp } from '../src/cli/whisper.ts';
import { encodeWav } from '../src/page/voice/recorder.ts';
import type { Integrations } from '../src/shared/types.ts';
import { tempRoot } from './helpers.ts';

const home = join(tempRoot(), '.home');
process.env.FLOORPLAN_HOME = home;
const cli = join(home, 'whisper-cli');
const log = join(home, 'whisper.log');
const models = join(home, 'whisper');
process.env.FLOORPLAN_WHISPER = cli;

/** What the fake's json mode writes, as whisper-cli's -ojf does: “sue stand” and “doc” doubtful */
const TOKENS = {
  transcription: [
    {
      text: ' Move the sue stand store into the doc.',
      tokens: [
        { text: '[_BEG_]', p: 1 },
        { text: ' Move', p: 0.98 },
        { text: ' the', p: 0.99 },
        { text: ' s', p: 0.31 },
        { text: 'ue', p: 0.9 },
        { text: ' stand', p: 0.44 },
        { text: ' store', p: 0.97 },
        { text: ' into', p: 0.99 },
        { text: ' the', p: 0.99 },
        { text: ' doc', p: 0.41 },
        { text: '.', p: 0.4 },
        { text: '[_EOT_]', p: 1 },
      ],
    },
  ],
};

/** The fake: logs its arguments, then does what MODE says */
function fakeWhisper(mode: 'text' | 'json' | 'sleep' | 'fail' | 'slow' | 'hang'): void {
  writeFileSync(
    cli,
    `#!/bin/sh
echo "start $$" >> "${log}"
printf '%s\\n' "$@" >> "${log}"
of=""
prev=""
for arg in "$@"; do [ "$prev" = "-of" ] && of="$arg"; prev="$arg"; done
case "${mode}" in
  json) printf ' Move the sue stand store into the doc.\n'
    cat > "$of.json" <<'JSON'
${JSON.stringify(TOKENS)}
JSON
    ;;
  text) printf ' Move the Zustand store.\\n [BLANK_AUDIO]\\n' ;;
  sleep) sleep 0.3; echo " Done." ;;
  slow) sleep 0.3; echo " Slow." ;;
  fail) echo "error: failed to load model" >&2; exit 3 ;;
  hang) exec sleep 30 ;;
esac
echo "end $$" >> "${log}"
`,
  );
  chmodSync(cli, 0o755);
}

let running: PlannerServer[] = [];
beforeEach(() => {
  rmSync(home, { recursive: true, force: true });
  mkdirSync(home, { recursive: true });
});
afterEach(() => {
  for (const server of running) server.stop();
  running = [];
});

async function serve(): Promise<string> {
  const server = await startServer(tempRoot(), { watchSources: false });
  running.push(server);
  return server.url;
}

const status = async (url: string) => ((await (await fetch(`${url}/api/integrations`)).json()) as Integrations).whisper;

/** One second of a tone, as the page would send it */
const clip = async (seconds = 1): Promise<Uint8Array<ArrayBuffer>> =>
  new Uint8Array(
    await encodeWav(new Float32Array(16_000 * seconds).map((_, index) => Math.sin(index / 9) * 0.3)).arrayBuffer(),
  );

const post = async (url: string, body: Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}) =>
  fetch(`${url}/api/voice/transcribe`, {
    method: 'POST',
    headers: { 'x-planner': '1', 'content-type': 'audio/wav', ...headers },
    body,
  });

const model = (file: string, bytes: number): void => {
  mkdirSync(models, { recursive: true });
  writeFileSync(join(models, file), new Uint8Array(bytes));
};

describe('status', () => {
  test('missing, then needs a model, then ready: looked up fresh each time', async () => {
    const url = await serve();
    expect((await status(url)).state).toBe('missing');
    fakeWhisper('text');
    expect(await status(url)).toMatchObject({ state: 'nomodel', cli, models: [], model: null });
    // brew's test model is never one to use
    model('for-tests-ggml-tiny.bin', 10);
    model('notes.txt', 10);
    expect((await status(url)).state).toBe('nomodel');
    model('ggml-tiny.en.bin', 100);
    expect(await status(url)).toMatchObject({ state: 'ready', model: 'ggml-tiny.en.bin' });
  });

  test('of several models the largest, unless one is picked; a picked one that went falls back', async () => {
    fakeWhisper('text');
    model('ggml-tiny.en.bin', 100);
    model('ggml-medium.en.bin', 300);
    const url = await serve();
    const ready = await status(url);
    expect(ready.model).toBe('ggml-medium.en.bin');
    expect(ready.models.map((item) => item.file)).toEqual(['ggml-tiny.en.bin', 'ggml-medium.en.bin']);
    saveSettings({ whisperModel: 'ggml-tiny.en.bin' });
    expect((await status(url)).model).toBe('ggml-tiny.en.bin');
    rmSync(join(models, 'ggml-tiny.en.bin'));
    expect((await status(url)).model).toBe('ggml-medium.en.bin');
  });

  test('a known model smaller than its size is a download in progress: shown, not used', async () => {
    fakeWhisper('text');
    model('ggml-base.en.bin', 1000);
    const url = await serve();
    expect(await status(url)).toMatchObject({
      state: 'nomodel',
      models: [],
      downloading: { file: 'ggml-base.en.bin', bytes: 1000, of: 147_964_211 },
    });
    // whole: a sparse file of the exact size, written in no time
    truncateSync(join(models, 'ggml-base.en.bin'), 147_964_211);
    expect(await status(url)).toMatchObject({ state: 'ready', model: 'ggml-base.en.bin', downloading: null });
  });
});

describe('transcribe', () => {
  test('runs whisper-cli on the clip in English with the word list as its prompt, and cleans the text', async () => {
    fakeWhisper('text');
    model('ggml-tiny.en.bin', 100);
    saveSettings({ voiceWords: ['Zustand', 'Čević'] });
    const url = await serve();
    const response = await post(url, await clip());
    expect(response.status).toBe(200);
    // no JSON from this build: the printed text, unmarked
    expect(await response.json()).toEqual({ text: 'Move the Zustand store.', unsure: [], fixed: [] });
    const args = readFileSync(log, 'utf8');
    expect(args).toContain(`-m\n${join(models, 'ggml-tiny.en.bin')}\n`);
    expect(args).toContain('-l\nen\n-nt\n-np\n-ojf\n-of\n');
    expect(args).toContain('--prompt\nGlossary: Zustand, Čević.\n');
    // the clip went once whisper was through with it
    expect(readdirSync(join(models, 'tmp'))).toEqual([]);
  });

  test('the words Whisper was unsure of come back with the text; the JSON goes with the clip', async () => {
    fakeWhisper('json');
    model('ggml-tiny.en.bin', 100);
    const url = await serve();
    const response = await post(url, await clip());
    expect(await response.json()).toEqual({
      text: 'Move the sue stand store into the doc.',
      unsure: [
        { start: 9, end: 18, p: 0.31 },
        { start: 34, end: 37, p: 0.41 },
      ],
      fixed: [],
    });
    expect(readdirSync(join(models, 'tmp'))).toEqual([]);
  });

  test("the reader's rules apply; a single dictionary word's and a thrice-undone one's don't", async () => {
    fakeWhisper('json');
    model('ggml-tiny.en.bin', 100);
    const dict = join(home, 'words');
    writeFileSync(dict, 'doc\nmove\nstore\n');
    setDictionary(dict);
    saveSettings({
      voiceRules: [
        { heard: 'sue stand', word: 'Zustand', undone: 0 },
        { heard: 'doc', word: 'Dock', undone: 0 },
        { heard: 'store', word: 'Store', undone: 3 },
      ],
    });
    const url = await serve();
    const body = (await (await post(url, await clip())).json()) as Record<string, unknown>;
    expect(body).toEqual({
      text: 'Move the Zustand store into the doc.',
      unsure: [{ start: 32, end: 35, p: 0.41 }],
      fixed: [{ start: 9, end: 16, heard: 'sue stand' }],
    });
    setDictionary('/usr/share/dict/words');
  });

  test('no word list, no prompt', async () => {
    fakeWhisper('text');
    model('ggml-tiny.en.bin', 100);
    const url = await serve();
    expect((await post(url, await clip())).status).toBe(200);
    expect(readFileSync(log, 'utf8')).not.toContain('--prompt');
  });

  test('409 before setup; what whisper says when it fails', async () => {
    const url = await serve();
    const before = await post(url, await clip());
    expect(before.status).toBe(409);
    expect(await before.json()).toEqual({ error: 'whisper not set up' });
    fakeWhisper('fail');
    model('ggml-tiny.en.bin', 100);
    const failed = await post(url, await clip());
    expect(failed.status).toBe(400);
    expect(((await failed.json()) as { error: string }).error).toBe('whisper failed: error: failed to load model');
    expect(readdirSync(join(models, 'tmp'))).toEqual([]);
  });

  test('a run that hangs is stopped', async () => {
    fakeWhisper('hang');
    model('ggml-tiny.en.bin', 100);
    setBaseTimeout(200);
    try {
      const url = await serve();
      const response = await post(url, await clip(0.1));
      expect(((await response.json()) as { error: string }).error).toBe('whisper took too long and was stopped');
    } finally {
      setBaseTimeout(30_000);
    }
  });

  test('two clips at once run one after the other', async () => {
    fakeWhisper('sleep');
    model('ggml-tiny.en.bin', 100);
    const url = await serve();
    const [a, b] = await Promise.all([post(url, await clip()), post(url, await clip())]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const marks = readFileSync(log, 'utf8')
      .split('\n')
      .filter((line) => /^(start|end) /.test(line))
      .map((line) => line.split(' ')[0]);
    expect(marks).toEqual(['start', 'end', 'start', 'end']);
  });

  test('only a 16 kHz mono WAV, not too big, and only with x-planner', async () => {
    fakeWhisper('text');
    model('ggml-tiny.en.bin', 100);
    const url = await serve();
    expect((await post(url, new TextEncoder().encode('RIFF....WAVEfmt nonsense, and some more of it'))).status).toBe(
      400,
    );
    expect((await post(url, await clip(), { 'content-type': 'application/json' })).status).toBe(400);
    const big = new Uint8Array(12 * 1024 * 1024 + 1);
    expect(((await (await post(url, big)).json()) as { error: string }).error).toBe('the body is too large');
    const forbidden = await fetch(`${url}/api/voice/transcribe`, {
      method: 'POST',
      headers: { 'content-type': 'audio/wav' },
      body: await clip(),
    });
    expect(forbidden.status).toBe(403);
    expect(existsSync(log)).toBe(false);
  });

  test("a dead server's clips are swept at start; a live one's stay", () => {
    const tmp = join(models, 'tmp');
    mkdirSync(tmp, { recursive: true });
    writeFileSync(join(tmp, `999999-a.wav`), 'x');
    writeFileSync(join(tmp, `${process.ppid}-b.wav`), 'x');
    sweepTmp();
    expect(readdirSync(tmp)).toEqual([`${process.ppid}-b.wav`]);
  });
});

describe('the port', () => {
  test("a repo's last port is remembered; a broken file reads as empty", () => {
    expect(rememberedPort('/repo')).toBeUndefined();
    rememberPort('/repo', 41234);
    rememberPort('/other', 41235);
    expect(rememberedPort('/repo')).toBe(41234);
    writeFileSync(join(home, 'ports.json'), '{nope');
    expect(rememberedPort('/repo')).toBeUndefined();
  });

  test('the server takes its preferred port, and any free one when that is taken', async () => {
    const free = await new Promise<number>((resolve) => {
      const probe = createServer().listen(0, '127.0.0.1', () => {
        const { port } = probe.address() as { port: number };
        probe.close(() => resolve(port));
      });
    });
    const first = await startServer(tempRoot(), { watchSources: false, preferPort: free });
    running.push(first);
    expect(first.port).toBe(free);
    const second = await startServer(tempRoot(), { watchSources: false, preferPort: free });
    running.push(second);
    expect(second.port).not.toBe(free);
    expect(second.port).toBeGreaterThan(0);
  });
});
