import { describe, expect, test } from 'bun:test';
import { checkWav } from '../src/cli/whisper.ts';
import { encodeWav, hasSpeech } from '../src/page/voice/recorder.ts';
import { parseSettings } from '../src/shared/settings.ts';
import {
  buildPrompt,
  cleanTranscript,
  cleanWords,
  insertAt,
  MAX_WORDS,
  PROMPT_BUDGET,
  promptTokens,
  wordsOfText,
} from '../src/shared/voice.ts';

describe('the word list', () => {
  test('trimmed, NFC, no repeats ignoring case, no empty or overlong ones', () => {
    // "C" + a combining caron is Č once normalised
    expect(cleanWords(['  Zustand ', 'zustand', '', 'Cˇević'.replace('ˇ', '̌'), 'x'.repeat(61), 3, 'a  b'])).toEqual([
      'Zustand',
      'Čević',
      'a b',
    ]);
    expect(cleanWords('Zustand')).toEqual([]);
    expect(cleanWords(Array.from({ length: MAX_WORDS + 5 }, (_, index) => `w${index}`))).toHaveLength(MAX_WORDS);
  });

  test('the dialog writes one per line', () => {
    expect(wordsOfText('floorplan\n\n  state.json \nFloorplan')).toEqual(['floorplan', 'state.json']);
  });

  test('settings keep a clean list and a model file name, nothing with a path', () => {
    expect(parseSettings({ voiceWords: ['a', 'a', ' b '], whisperModel: 'ggml-base.en.bin' })).toEqual({
      voiceWords: ['a', 'b'],
      whisperModel: 'ggml-base.en.bin',
    });
    expect(parseSettings({ voiceWords: 'a', whisperModel: '../x.bin' })).toEqual({});
    expect(parseSettings({ whisperModel: null })).toEqual({ whisperModel: null });
  });
});

describe('the prompt', () => {
  test('a sentence, so Whisper keeps its punctuation', () => {
    expect(buildPrompt(['Zustand', 'Čević']).prompt).toBe('Glossary: Zustand, Čević.');
    expect(buildPrompt([])).toEqual({ prompt: null, used: 0, tokens: 0 });
  });

  test('the first words that fit the budget; the rest are left out', () => {
    const words = Array.from({ length: 200 }, (_, index) => `word${index}`);
    const { prompt, used, tokens } = buildPrompt(words);
    expect(used).toBeGreaterThan(10);
    expect(used).toBeLessThan(words.length);
    expect(tokens).toBeLessThanOrEqual(PROMPT_BUDGET);
    expect(prompt).toStartWith('Glossary: word0, word1,');
    expect(promptTokens(`Glossary: ${words.slice(0, used + 1).join(', ')}.`)).toBeGreaterThan(PROMPT_BUDGET);
  });
});

describe("Whisper's output", () => {
  test('non-speech marks and line breaks go', () => {
    expect(cleanTranscript(' [BLANK_AUDIO]\n Move the store. (keyboard clicking)\n Done.\n', 6)).toBe(
      'Move the store. Done.',
    );
    expect(cleanTranscript('[BLANK_AUDIO]', 2)).toBe('');
  });

  test('a short clip that is only a stock phrase is noise; a long one, or more words, is kept', () => {
    expect(cleanTranscript(' Thank you.', 1.5)).toBe('');
    expect(cleanTranscript('Thanks for watching!', 3)).toBe('');
    expect(cleanTranscript('Thank you.', 8)).toBe('Thank you.');
    expect(cleanTranscript('Thank you, that works.', 2)).toBe('Thank you, that works.');
  });
});

describe('inserting at the caret', () => {
  test('spaces where words would touch, none before punctuation or at the edges', () => {
    expect(insertAt('', 0, 'Hello.')).toEqual({ text: 'Hello.', caret: 6 });
    expect(insertAt('Fix this', 8, 'now.')).toEqual({ text: 'Fix this now.', caret: 13 });
    expect(insertAt('Fix this.', 8, 'now')).toEqual({ text: 'Fix this now.', caret: 12 });
    expect(insertAt('a b', 1, 'x')).toEqual({ text: 'a x b', caret: 3 });
    expect(insertAt('end ', 99, 'x')).toEqual({ text: 'end x', caret: 5 });
  });
});

describe('the WAV', () => {
  test("the page's encoder writes what the server takes", async () => {
    const pcm = new Float32Array(16_000).map((_, index) => Math.sin(index / 10) * 0.5);
    const wav = new Uint8Array(await encodeWav(pcm).arrayBuffer());
    expect(wav.byteLength).toBe(44 + 32_000);
    expect(() => checkWav(wav)).not.toThrow();
    const stereo = wav.slice();
    stereo[22] = 2;
    expect(() => checkWav(stereo)).toThrow('16 kHz mono');
    expect(() => checkWav(new TextEncoder().encode('not audio at all, not at all, not at all, no'))).toThrow();
  });

  test('speech is any 30 ms above the room', () => {
    expect(hasSpeech(new Float32Array(16_000))).toBe(false);
    const quiet = new Float32Array(16_000).fill(0.002);
    expect(hasSpeech(quiet)).toBe(false);
    quiet.fill(0.2, 8000, 8600);
    expect(hasSpeech(quiet)).toBe(true);
  });
});
