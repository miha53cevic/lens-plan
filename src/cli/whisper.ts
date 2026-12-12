// Voice on this Mac: Homebrew's whisper-cli (`brew install whisper-cpp`) and a model the reader downloaded
// into ~/.floorplan/whisper/. Nothing is cached: every status and every transcription looks again, so a
// model removed or installed by hand shows at once.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  applyRules,
  buildPrompt,
  cleanTranscript,
  isModelFile,
  knownModel,
  segmentsOf,
  transcriptOf,
  type Transcript,
} from '../shared/voice.ts';
import type { WhisperStatus } from '../shared/types.ts';
import { PlannerError } from './paths.ts';
import { plannerHome, readSettings } from './settings.ts';

/** Where models go: the reader's own folder, beside the settings */
export const whisperDir = (): string => join(plannerHome(), 'whisper');
const tmpDir = (): string => join(whisperDir(), 'tmp');

/** Homebrew's prefix on Apple silicon: a server started from a shell without it on the PATH still finds it */
const BREW_CLI = '/opt/homebrew/bin/whisper-cli';

/** The largest WAV taken: 5 minutes of 16 kHz mono 16-bit is ~9.6 MB */
export const MAX_WAV_BYTES = 12 * 1024 * 1024;

/** A run's limit: model loading and Metal's first compile, then twice the clip */
let baseTimeoutMs = 30_000;
/** For tests: a hung run is stopped sooner */
export const setBaseTimeout = (ms: number): void => {
  baseTimeoutMs = ms;
};

/** whisper-cli: FLOORPLAN_WHISPER (tests), then the PATH, then Homebrew's prefix */
function findCli(): string | null {
  const own = process.env.FLOORPLAN_WHISPER;
  if (own) return existsSync(own) ? own : null;
  return Bun.which('whisper-cli') ?? (existsSync(BREW_CLI) ? BREW_CLI : null);
}

/** Homebrew's version, from where the link points (…/Cellar/whisper-cpp/1.9.6/bin/whisper-cli) */
function versionOf(cli: string): string | null {
  try {
    return realpathSync(cli).match(/\/Cellar\/[^/]+\/([^/]+)\//)?.[1] ?? null;
  } catch {
    return null;
  }
}

/** The model files there, whole ones apart from a known model still being downloaded */
function listModels(): { models: { file: string; bytes: number }[]; downloading: WhisperStatus['downloading'] } {
  const dir = whisperDir();
  if (!existsSync(dir)) return { models: [], downloading: null };
  const files = readdirSync(dir)
    .filter((file) => isModelFile(file) && file.startsWith('ggml-') && !file.includes('for-tests'))
    .flatMap((file) => {
      const stat = statSync(join(dir, file), { throwIfNoEntry: false });
      return stat?.isFile() ? [{ file, bytes: stat.size }] : [];
    })
    .sort((a, b) => a.bytes - b.bytes);
  const partial = (item: { file: string; bytes: number }): boolean => {
    const known = knownModel(item.file);
    return known !== undefined && item.bytes < known.bytes;
  };
  const writing = files.find(partial);
  return {
    models: files.filter((item) => !partial(item)),
    downloading: writing ? { file: writing.file, bytes: writing.bytes, of: knownModel(writing.file)!.bytes } : null,
  };
}

/** As the reader would type it */
const shownDir = (dir: string): string => (dir.startsWith(homedir() + '/') ? '~' + dir.slice(homedir().length) : dir);

export function whisperStatus(): WhisperStatus {
  const cli = findCli();
  const { models, downloading } = listModels();
  const chosen = readSettings().whisperModel;
  // the picked one while it's there; else the largest, which is the most accurate
  const model = models.find((item) => item.file === chosen)?.file ?? models.at(-1)?.file ?? null;
  return {
    state: !cli ? 'missing' : !model ? 'nomodel' : 'ready',
    cli,
    version: cli ? versionOf(cli) : null,
    dir: shownDir(whisperDir()),
    models,
    downloading,
    model,
  };
}

/** Seconds of audio in a WAV our page wrote: 16 kHz mono 16-bit after a 44-byte header */
const wavSeconds = (bytes: number): number => Math.max(0, bytes - 44) / 32_000;

/** Only what the page's encoder writes: RIFF/WAVE, PCM, one channel, 16 kHz, 16-bit */
export function checkWav(wav: Uint8Array): void {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const tag = (at: number): string => String.fromCharCode(...wav.subarray(at, at + 4));
  const ok =
    wav.byteLength > 44 &&
    tag(0) === 'RIFF' &&
    tag(8) === 'WAVE' &&
    tag(12) === 'fmt ' &&
    view.getUint16(20, true) === 1 &&
    view.getUint16(22, true) === 1 &&
    view.getUint32(24, true) === 16_000 &&
    view.getUint16(34, true) === 16;
  if (!ok) throw new PlannerError('not a 16 kHz mono WAV');
}

/** One run at a time per server: two tabs' clips wait their turn */
let queue: Promise<unknown> = Promise.resolve();
let running = 0;

/** A transcription is running or waiting: the idle stop waits for it */
export const transcribing = (): boolean => running > 0;

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it's there, another user's
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/**
 * The temp WAVs a killed server left behind, at a server's start. Each is named by its server's pid, and
 * another repository's server may be transcribing now: only a dead process's clips go.
 */
export function sweepTmp(): void {
  const dir = tmpDir();
  if (!existsSync(dir)) return;
  for (const file of readdirSync(dir)) {
    const pid = Number(file.split('-')[0]);
    if (!Number.isInteger(pid) || pid === process.pid || !alive(pid)) rmSync(join(dir, file), { force: true });
  }
}

/** The system's word list, on every Mac: a rule whose heard side is one of these words is only ever suggested */
let dictionaryFile = '/usr/share/dict/words';
let dictionary: Set<string> | null = null;
/** For tests */
export const setDictionary = (file: string): void => {
  dictionaryFile = file;
  dictionary = null;
};

/** Read once: a system file that doesn't change while the server runs. Missing, every word counts as one (the safe side). */
export function isDictionaryWord(word: string): boolean {
  if (!dictionary) {
    try {
      dictionary = new Set(readFileSync(dictionaryFile, 'utf8').toLowerCase().split('\n'));
    } catch {
      return true;
    }
  }
  return dictionary.has(word.toLowerCase());
}

export class WhisperNotReady extends PlannerError {}

type Run = Transcript & { ms: number; seconds: number; model: string };

/**
 * Transcribes one clip with the reader's words as the prompt: the text, the words Whisper wasn't sure of, and
 * where the reader's rules changed it. Throws WhisperNotReady before setup.
 */
export async function transcribe(wav: Uint8Array): Promise<Run> {
  checkWav(wav);
  running++;
  const run = queue.then(() => runOnce(wav));
  queue = run.catch(() => {});
  try {
    return await run;
  } finally {
    running--;
  }
}

async function runOnce(wav: Uint8Array): Promise<Run> {
  const status = whisperStatus();
  if (status.state !== 'ready') throw new WhisperNotReady('whisper not set up');
  const seconds = wavSeconds(wav.byteLength);
  const settings = readSettings();
  const { prompt } = buildPrompt(settings.voiceWords);
  mkdirSync(tmpDir(), { recursive: true });
  const base = join(tmpDir(), `${process.pid}-${crypto.randomUUID()}`);
  const file = `${base}.wav`;
  const start = performance.now();
  try {
    writeFileSync(file, wav);
    const args = [
      status.cli!,
      '-m',
      join(whisperDir(), status.model!),
      '-f',
      file,
      '-l',
      'en',
      '-nt',
      '-np',
      '-ojf',
      '-of',
      base,
    ];
    if (prompt) args.push('--prompt', prompt);
    const child = Bun.spawn(args, { stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' });
    let killed = false;
    const timer = setTimeout(
      () => {
        killed = true;
        child.kill('SIGKILL');
      },
      baseTimeoutMs + seconds * 2000,
    );
    const output = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    const code = await child.exited;
    clearTimeout(timer);
    // killed, its output isn't waited for: a child of its own may still hold the pipes
    if (killed) {
      output.catch(() => {});
      throw new PlannerError('whisper took too long and was stopped');
    }
    const [out, err] = await output;
    if (code !== 0) {
      const last = err.trim().split('\n').at(-1) ?? '';
      throw new PlannerError(`whisper failed${last ? `: ${last.slice(0, 200)}` : ` (exit ${code})`}`);
    }
    // the JSON has each token's p; a build that didn't write it gives the plain text, unmarked
    let read: { text: string; unsure: Transcript['unsure'] } = { text: cleanTranscript(out, seconds), unsure: [] };
    try {
      const segments = segmentsOf(JSON.parse(readFileSync(`${base}.json`, 'utf8')));
      if (segments) read = transcriptOf(segments, seconds);
    } catch {
      // no JSON: the stdout text stands
    }
    const transcript = applyRules(read, settings.voiceRules, isDictionaryWord);
    return { ...transcript, ms: performance.now() - start, seconds, model: status.model! };
  } finally {
    rmSync(file, { force: true });
    rmSync(`${base}.json`, { force: true });
  }
}
