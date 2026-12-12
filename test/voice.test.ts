import { describe, expect, test } from 'bun:test';
import { checkWav } from '../src/cli/whisper.ts';
import { encodeWav, hasSpeech } from '../src/page/voice/recorder.ts';
import { parseSettings } from '../src/shared/settings.ts';
import {
  applyRules,
  cleanRules,
  learnRule,
  segmentsOf,
  shiftSpans,
  suggestFixes,
  transcriptOf,
  undoRule,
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
    expect(insertAt('', 0, 'Hello.')).toEqual({ text: 'Hello.', caret: 6, start: 0 });
    expect(insertAt('Fix this', 8, 'now.')).toEqual({ text: 'Fix this now.', caret: 13, start: 9 });
    expect(insertAt('Fix this.', 8, 'now')).toEqual({ text: 'Fix this now.', caret: 12, start: 9 });
    expect(insertAt('a b', 1, 'x')).toEqual({ text: 'a x b', caret: 3, start: 2 });
    expect(insertAt('end ', 99, 'x')).toEqual({ text: 'end x', caret: 5, start: 4 });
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

const tokens = (...pairs: [string, number][]) => pairs.map(([text, p]) => ({ text, p }));
const seg = (...pairs: [string, number][]) => ({
  text: pairs
    .map(([text]) => text)
    .filter((text) => !text.startsWith('[_'))
    .join(''),
  tokens: tokens(...pairs),
});
const spans = (t: { text: string; unsure: { start: number; end: number }[] }) =>
  t.unsure.map((mark) => t.text.slice(mark.start, mark.end));

describe('what Whisper was unsure of', () => {
  test("a word's p is its weakest piece; short common words and punctuation are never marked", () => {
    const t = transcriptOf(
      [
        seg(
          ['[_BEG_]', 1],
          [' The', 0.2],
          [' s', 0.3],
          ['ue', 0.9],
          [' store', 0.95],
          [',', 0.1],
          [' ok', 0.6],
          ['[_EOT_]', 1],
        ),
      ],
      5,
    );
    expect(t.text).toBe('The sue store, ok');
    expect(t.unsure).toEqual([{ start: 4, end: 7, p: 0.3 }]);
  });

  test('neighbours merge up to three words; a word between them breaks the run', () => {
    const low = (word: string): [string, number] => [` ${word}`, 0.2];
    const t = transcriptOf([seg(low('one'), low('two'), low('three'), low('four'), [' mid', 0.9], low('five'))], 5);
    expect(spans(t)).toEqual(['one two three', 'four', 'five']);
  });

  test('non-speech marks go and offsets still fit; a segment whose tokens do not spell it goes in unmarked', () => {
    const t = transcriptOf(
      [
        seg([' [BLANK', 0.1], ['_AUDIO]', 0.1], [' Hello', 0.3]),
        { text: ' Čević is here.', tokens: tokens([' \ufffd', 0.1], ['evi\u0107 is here.', 0.1]) },
      ],
      5,
    );
    expect(t.text).toBe('Hello Čević is here.');
    expect(spans(t)).toEqual(['Hello']);
  });

  test("a short clip of only a stock phrase is nothing; segmentsOf takes -ojf's shape only", () => {
    expect(transcriptOf([seg([' Thank', 0.9], [' you.', 0.9])], 1)).toEqual({ text: '', unsure: [] });
    expect(segmentsOf({ transcription: [{ text: ' Hi', tokens: [{ text: ' Hi', p: 0.5 }, { id: 3 }] }] })).toEqual([
      { text: ' Hi', tokens: [{ text: ' Hi', p: 0.5 }] },
    ]);
    expect(segmentsOf({ result: {} })).toBeNull();
    expect(segmentsOf({ transcription: [{ tokens: [] }] })).toBeNull();
  });
});

describe('fixes', () => {
  const words = ['Zustand', 'Dock', 'listPlans', 'floorplan'];
  test('your words that are spelled or sound nearly the same, best first; a rule for it first of all', () => {
    expect(suggestFixes('sue stand', words, [])).toEqual(['Zustand']);
    expect(suggestFixes('doc', words, [])).toEqual(['Dock']);
    expect(suggestFixes('list plans', words, [])).toEqual(['listPlans']);
    expect(suggestFixes('floor plan', words, [])).toEqual(['floorplan']);
    expect(suggestFixes('store', words, [])).toEqual([]);
    expect(suggestFixes('Doc', words, [{ heard: 'doc', word: 'Docker', undone: 5 }])).toEqual(['Docker', 'Dock']);
    // the word itself is no fix
    expect(suggestFixes('Dock', words, [])).toEqual([]);
  });

  test('rules: whole words, ignoring case and accents, the longest first; a doubtful mark they replace goes', () => {
    const dict = new Set(['doc', 'for']);
    const t = applyRules(
      {
        text: 'Sue  Stand and sue stand in the doc, for café.',
        unsure: [
          { start: 32, end: 35, p: 0.4 },
          { start: 0, end: 10, p: 0.2 },
        ],
      },
      [
        { heard: 'sue stand', word: 'Zustand', undone: 0 },
        { heard: 'doc', word: 'Dock', undone: 0 },
        { heard: 'for', word: 'four', undone: 0 },
        { heard: 'cafe', word: 'Café', undone: 0 },
        { heard: 'stand', word: 'Stand!', undone: 0 },
      ],
      (word) => dict.has(word),
    );
    expect(t.text).toBe('Zustand and Zustand in the doc, for Café.');
    expect(t.fixed.map((mark) => [t.text.slice(mark.start, mark.end), mark.heard])).toEqual([
      ['Zustand', 'Sue  Stand'],
      ['Zustand', 'sue stand'],
      ['Café', 'café'],
    ]);
    expect(spans(t)).toEqual(['doc']);
  });

  test('rules as saved; learning replaces one for the same heard and puts it first; undo counts', () => {
    expect(
      cleanRules([
        { heard: ' sue  stand ', word: 'Zustand', undone: 1.5 },
        { heard: 'Sue Stand', word: 'Other' },
        { heard: 'same', word: 'same' },
        { heard: 'x'.repeat(61), word: 'y' },
        'junk',
      ]),
    ).toEqual([{ heard: 'sue stand', word: 'Zustand', undone: 0 }]);
    const rules = learnRule([{ heard: 'doc', word: 'Dock', undone: 2 }], 'sue stand', 'Zustand');
    expect(learnRule(rules, 'Doc', 'Docker')).toEqual([
      { heard: 'Doc', word: 'Docker', undone: 0 },
      { heard: 'sue stand', word: 'Zustand', undone: 0 },
    ]);
    expect(undoRule(rules, 'Sue Stand')[0]).toEqual({ heard: 'sue stand', word: 'Zustand', undone: 1 });
  });

  test('marks move with an edit before them, stay for one after, and go with one through them', () => {
    const marks = [
      { start: 4, end: 7 },
      { start: 12, end: 15 },
    ];
    expect(shiftSpans(marks, 'The sue and the doc', 'Oh, The sue and the doc')).toEqual([
      { start: 8, end: 11 },
      { start: 16, end: 19 },
    ]);
    expect(shiftSpans(marks, 'The sue and the doc', 'The sue and the doc!')).toEqual(marks);
    expect(shiftSpans(marks, 'The sue and the doc', 'The sur and the doc')).toEqual([{ start: 12, end: 15 }]);
  });
});
