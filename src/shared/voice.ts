// Voice's pure parts, used by the server (cli/whisper.ts) and the page (the Integrations dialog): the
// word list, the prompt Whisper is given from it, and the clean-up of what it hands back.

/** Whisper reads at most 224 prompt tokens; this leaves room for the sentence around the words */
export const PROMPT_BUDGET = 200;
export const MAX_WORDS = 300;
const MAX_WORD_LENGTH = 60;

/** The word list as saved: trimmed, NFC, 1–60 characters, no repeats (ignoring case), at most MAX_WORDS. */
export function cleanWords(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const words: string[] = [];
  for (const item of input) {
    if (typeof item !== 'string') continue;
    const word = item.normalize('NFC').trim().replace(/\s+/g, ' ');
    if (!word || word.length > MAX_WORD_LENGTH) continue;
    const key = word.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    words.push(word);
    if (words.length === MAX_WORDS) break;
  }
  return words;
}

/** The dialog's text, one word per line, as a list */
export const wordsOfText = (text: string): string[] => cleanWords(text.split('\n'));

/** A rough count, characters ÷ 3.2: no tokenizer is shipped for an exact one */
export const promptTokens = (prompt: string): number => Math.ceil(prompt.length / 3.2);

const sentence = (words: string[]): string => `Glossary: ${words.join(', ')}.`;

/**
 * The prompt Whisper is given: the words as a sentence (Whisper copies the prompt's style, so a bare
 * list would come back without punctuation), as many as fit the budget, the first ones first.
 */
export function buildPrompt(words: string[]): { prompt: string | null; used: number; tokens: number } {
  let used = 0;
  while (used < words.length && promptTokens(sentence(words.slice(0, used + 1))) <= PROMPT_BUDGET) used++;
  if (used === 0) return { prompt: null, used: 0, tokens: 0 };
  const prompt = sentence(words.slice(0, used));
  return { prompt, used, tokens: promptTokens(prompt) };
}

/** What Whisper writes on near-silence, from its training on subtitles */
const STOCK = new Set([
  'thank you',
  'thanks',
  'thank you very much',
  'thanks for watching',
  'thank you for watching',
  'thank you so much for watching',
  'please subscribe',
  'bye',
  'you',
  'okay',
]);

/** A clip shorter than this whose whole text is a stock phrase is taken as noise */
const STOCK_CLIP_SECONDS = 4;

/**
 * Whisper's output as text to insert: its non-speech marks (`[BLANK_AUDIO]`, `(upbeat music)`) and
 * line breaks gone, and a short clip that came back as only a stock phrase dropped.
 */
export function cleanTranscript(raw: string, seconds: number): string {
  const text = raw
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const bare = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!bare) return '';
  if (seconds < STOCK_CLIP_SECONDS && STOCK.has(bare)) return '';
  return text;
}

/** Inserts dictated text at `at` in `text`, with a space either side where a word would otherwise touch it. */
export function insertAt(text: string, at: number, insert: string): { text: string; caret: number; start: number } {
  const place = Math.max(0, Math.min(at, text.length));
  const before = text.slice(0, place);
  const after = text.slice(place);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const trail = after && !/^[\s.,;:!?]/.test(after) ? ' ' : '';
  const joined = `${before}${lead}${insert}${trail}`;
  return { text: joined + after, caret: joined.length, start: before.length + lead.length };
}

/**
 * The models the Integrations dialog offers, the recommended first, with their exact sizes on Hugging Face: curl writes
 * straight to the file, so a known model still smaller than its size is a download in progress, not a model.
 */
export const WHISPER_MODELS = [
  {
    id: 'turbo',
    file: 'ggml-large-v3-turbo-q5_0.bin',
    label: 'Turbo',
    bytes: 574_041_195,
    hint: 'Best with accents and names · about 1–2 s a take',
    recommended: true,
  },
  { id: 'small', file: 'ggml-small.en.bin', label: 'Small', bytes: 487_614_201, hint: 'Good · about 1 s a take' },
  { id: 'base', file: 'ggml-base.en.bin', label: 'Base', bytes: 147_964_211, hint: 'Fastest · weakest with accents' },
] as const;

export const knownModel = (file: string) => WHISPER_MODELS.find((model) => model.file === file);

/** Decimal megabytes, as Hugging Face and Finder count them */
export const megabytes = (bytes: number): string => `${Math.round(bytes / 1_000_000)} MB`;

export const modelCommand = (file: string): string =>
  `curl -L --create-dirs -o ~/.floorplan/whisper/${file} https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${file}`;

export const BREW_COMMAND = 'brew install whisper-cpp';

/** A model's file name as the settings keep it: a `.bin` in the models folder, nothing with a path */
export const isModelFile = (value: unknown): value is string =>
  typeof value === 'string' && /^[\w.-]{1,120}\.bin$/.test(value);

// ---- what Whisper wasn't sure of, and the fixes the reader taught it ----

/** A token as whisper-cli's `-ojf` JSON has it: its text and how sure Whisper was of it (0–1) */
export type Token = { text: string; p: number };
export type Segment = { text: string; tokens: Token[] };
/** A word or run of words (offsets into the transcript) Whisper wasn't sure of; `p`: its least sure token */
export type Unsure = { start: number; end: number; p: number };
/** Where a learned rule changed the transcript; `heard`: what Whisper wrote there */
export type Fixed = { start: number; end: number; heard: string };
/** A fix the reader taught it: `heard` becomes `word`; `undone`: how often the reader undid it */
export type VoiceRule = { heard: string; word: string; undone: number };
export type Transcript = { text: string; unsure: Unsure[]; fixed: Fixed[] };

/** Below this, a word is marked; clear speech comes back near 1 on every word */
export const UNSURE_P = 0.5;
/** A mark covers at most this many neighbouring words */
const MAX_RUN = 3;
/** Undone this often, a rule stops applying by itself and is only suggested */
export const RULE_STRIKES = 3;
export const MAX_RULES = 300;

/** Short words a doubtful reading of costs nothing: never marked */
const STOP = new Set(
  'a an and are as at be but by do for from had has have he her his i if in is it its me my no not of on or our she so than that the their them then there they this to up us was we were what when which who will with you your'.split(
    ' ',
  ),
);

/** whisper.cpp's own tokens (`[_BEG_]`, `[_TT_150]`, `[_EOT_]`): not text */
const SPECIAL = /^\[_[^\]]*\]$/;

const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu;

/** The segments of whisper-cli's `-ojf` JSON; null when it isn't that shape */
export function segmentsOf(json: unknown): Segment[] | null {
  const list = (json as { transcription?: unknown } | null)?.transcription;
  if (!Array.isArray(list)) return null;
  const out: Segment[] = [];
  for (const item of list as { text?: unknown; tokens?: unknown }[]) {
    if (typeof item?.text !== 'string') return null;
    const tokens = Array.isArray(item.tokens)
      ? (item.tokens as { text?: unknown; p?: unknown }[]).flatMap((token) =>
          typeof token?.text === 'string' && typeof token.p === 'number' && Number.isFinite(token.p)
            ? [{ text: token.text, p: token.p }]
            : [],
        )
      : [];
    out.push({ text: item.text, tokens });
  }
  return out;
}

/**
 * The transcript and its doubtful words, from the tokens: each character keeps its token's p, the clean-up
 * (`cleanTranscript`'s) runs on them, and a word's p is its least sure character's, so a word Whisper split
 * into pieces (“s” “ue”) counts its weakest piece. A segment whose tokens don't spell its text (a character
 * split across tokens) goes in as its text, unmarked.
 */
export function transcriptOf(segments: Segment[], seconds: number): { text: string; unsure: Unsure[] } {
  const chars: string[] = [];
  const probs: number[] = [];
  const push = (text: string, p: number) => {
    for (let at = 0; at < text.length; at++) {
      chars.push(text[at]!);
      probs.push(p);
    }
  };
  for (const segment of segments) {
    const tokens = segment.tokens.filter((token) => !SPECIAL.test(token.text));
    if (tokens.map((token) => token.text).join('') !== segment.text) push(segment.text, 1);
    else for (const token of tokens) push(token.text, token.p);
  }
  // non-speech marks out, as cleanTranscript does; white space collapsed, keeping each character's p
  const kept: { ch: string; p: number }[] = [];
  let depth = 0;
  let closer = '';
  chars.forEach((ch, at) => {
    if (depth === 0 && (ch === '[' || ch === '(')) {
      depth = 1;
      closer = ch === '[' ? ']' : ')';
      kept.push({ ch: ' ', p: 1 });
    } else if (depth > 0) {
      if (ch === closer) depth = 0;
    } else kept.push({ ch: /\s/.test(ch) ? ' ' : ch, p: probs[at]! });
  });
  const squeezed = kept.filter((item, at) => item.ch !== ' ' || (at > 0 && kept[at - 1]!.ch !== ' '));
  while (squeezed[0]?.ch === ' ') squeezed.shift();
  while (squeezed.at(-1)?.ch === ' ') squeezed.pop();
  const text = squeezed.map((item) => item.ch).join('');
  if (!cleanTranscript(text, seconds)) return { text: '', unsure: [] };

  const unsure: (Unsure & { words: number })[] = [];
  for (const match of text.matchAll(WORD)) {
    const start = match.index;
    const end = start + match[0].length;
    if (STOP.has(match[0].toLowerCase())) continue;
    const p = Math.min(...squeezed.slice(start, end).map((item) => item.p));
    if (p >= UNSURE_P) continue;
    const last = unsure.at(-1);
    if (last && last.words < MAX_RUN && /^\s+$/.test(text.slice(last.end, start))) {
      last.end = end;
      last.p = Math.min(last.p, p);
      last.words++;
    } else unsure.push({ start, end, p, words: 1 });
  }
  return { text, unsure: unsure.map(({ start, end, p }) => ({ start, end, p: Math.round(p * 100) / 100 })) };
}

/** Case and accents gone, character for character, so offsets in the folded text are the original's */
export const fold = (text: string): string =>
  text
    .split('')
    .map((ch) => {
      const base = ch.normalize('NFD')[0]!.toLowerCase();
      return base.length === 1 ? base : ch;
    })
    .join('');

/** A rule's key: what was heard, folded, its spaces single */
export const ruleKey = (heard: string): string => fold(heard).replace(/\s+/g, ' ').trim();

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A rule that applies by itself: not undone too often, and not a single word the dictionary has (“for”, “doc”) */
export const ruleApplies = (rule: VoiceRule, isDictionaryWord: (word: string) => boolean): boolean =>
  rule.undone < RULE_STRIKES && (/\s/.test(rule.heard.trim()) || !isDictionaryWord(ruleKey(rule.heard)));

/**
 * The reader's rules on a transcript: whole words, ignoring case and accents, the longest heard first; the
 * word goes in as the reader spelled it. A doubtful mark a rule replaced goes; the others move with the text.
 */
export function applyRules(
  transcript: { text: string; unsure: Unsure[] },
  rules: VoiceRule[],
  isDictionaryWord: (word: string) => boolean,
): Transcript {
  const folded = fold(transcript.text);
  const found: { start: number; end: number; word: string }[] = [];
  const active = rules.filter((rule) => ruleApplies(rule, isDictionaryWord));
  active.sort((a, b) => b.heard.length - a.heard.length);
  for (const rule of active) {
    const parts = ruleKey(rule.heard).split(' ').map(escape);
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${parts.join('\\s+')}(?![\\p{L}\\p{N}])`, 'gu');
    for (const match of folded.matchAll(pattern)) {
      const start = match.index;
      const end = start + match[0].length;
      if (found.some((other) => start < other.end && end > other.start)) continue;
      if (transcript.text.slice(start, end) === rule.word) continue;
      found.push({ start, end, word: rule.word });
    }
  }
  if (found.length === 0) return { ...transcript, fixed: [] };
  found.sort((a, b) => a.start - b.start);
  let text = '';
  let at = 0;
  const fixed: Fixed[] = [];
  for (const item of found) {
    text += transcript.text.slice(at, item.start);
    fixed.push({
      start: text.length,
      end: text.length + item.word.length,
      heard: transcript.text.slice(item.start, item.end),
    });
    text += item.word;
    at = item.end;
  }
  text += transcript.text.slice(at);
  const moved = (position: number): number =>
    position +
    found
      .filter((item) => item.end <= position)
      .reduce((sum, item) => sum + item.word.length - (item.end - item.start), 0);
  const unsure = transcript.unsure
    .filter((mark) => !found.some((item) => mark.start < item.end && mark.end > item.start))
    .map((mark) => ({ ...mark, start: moved(mark.start), end: moved(mark.end) }));
  return { text, unsure, fixed };
}

/** Only letters and digits, folded: “list plans” and “listPlans” are the same */
const squash = (text: string): string => fold(text).replace(/[^\p{L}\p{N}]/gu, '');

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, at) => at);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length]!;
}

/** A rough sound key: the first letter (z as s, c and q as k), then the consonants, runs as one */
function soundKey(text: string): string {
  const letters = squash(text)
    .replace(/ph/g, 'f')
    .replace(/ck/g, 'k')
    .replace(/[cq]/g, 'k')
    .replace(/z/g, 's')
    .replace(/x/g, 'ks');
  if (!letters) return '';
  const key = letters[0] + letters.slice(1).replace(/[aeiouyhw]/g, '');
  return key.replace(/(.)\1+/g, '$1');
}

/**
 * What a doubtful span likely was, best first, at most three: a rule taught for it (even one that no longer
 * applies by itself), then the reader's words that are spelled or sound nearly the same.
 */
export function suggestFixes(heard: string, words: string[], rules: VoiceRule[]): string[] {
  const out: string[] = [];
  const add = (word: string) => {
    if (word !== heard && !out.includes(word)) out.push(word);
  };
  const key = ruleKey(heard);
  for (const rule of rules) if (ruleKey(rule.heard) === key) add(rule.word);
  const bare = squash(heard);
  if (bare.length >= 3) {
    const sound = soundKey(heard);
    words
      .map((word) => {
        const other = squash(word);
        const apart = distance(bare, other);
        const near = apart <= Math.max(1, Math.floor(Math.max(bare.length, other.length) / 3));
        const alike = sound.length >= 2 && soundKey(word) === sound;
        return { word, apart, ok: other.length >= 2 && (near || alike) };
      })
      .filter((item) => item.ok)
      .sort((a, b) => a.apart - b.apart)
      .forEach((item) => add(item.word));
  }
  return out.slice(0, 3);
}

/** The rules as saved: each side 1–60 characters, one per heard key (the first), at most MAX_RULES */
export function cleanRules(input: unknown): VoiceRule[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: VoiceRule[] = [];
  for (const item of input as Partial<VoiceRule>[]) {
    if (typeof item?.heard !== 'string' || typeof item.word !== 'string') continue;
    const heard = item.heard.normalize('NFC').trim().replace(/\s+/g, ' ');
    const word = item.word.normalize('NFC').trim().replace(/\s+/g, ' ');
    if (!heard || !word || heard.length > MAX_WORD_LENGTH || word.length > MAX_WORD_LENGTH || heard === word) continue;
    const key = ruleKey(heard);
    if (seen.has(key)) continue;
    seen.add(key);
    const undone = Number.isInteger(item.undone) ? Math.max(0, Math.min(99, item.undone!)) : 0;
    out.push({ heard, word, undone });
    if (out.length === MAX_RULES) break;
  }
  return out;
}

/** Picking a fix: the rule for what was heard, new or replacing the old one, first in the list */
export const learnRule = (rules: VoiceRule[], heard: string, word: string): VoiceRule[] =>
  cleanRules([{ heard, word, undone: 0 }, ...rules.filter((rule) => ruleKey(rule.heard) !== ruleKey(heard))]);

/** Undo on a fixed word: its rule is undone once more */
export const undoRule = (rules: VoiceRule[], heard: string): VoiceRule[] =>
  rules.map((rule) => (ruleKey(rule.heard) === ruleKey(heard) ? { ...rule, undone: rule.undone + 1 } : rule));

/** One contiguous edit (what typing is) from `before` to `after`: spans after it move, spans it touched go */
export function shiftSpans<T extends { start: number; end: number }>(spans: T[], before: string, after: string): T[] {
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head++;
  let tail = 0;
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  )
    tail++;
  const editEnd = before.length - tail;
  const delta = after.length - before.length;
  return spans.flatMap((span) => {
    if (span.end <= head) return [span];
    if (span.start >= editEnd) return [{ ...span, start: span.start + delta, end: span.end + delta }];
    return [];
  });
}
