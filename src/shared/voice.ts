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
export function insertAt(text: string, at: number, insert: string): { text: string; caret: number } {
  const place = Math.max(0, Math.min(at, text.length));
  const before = text.slice(0, place);
  const after = text.slice(place);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const trail = after && !/^[\s.,;:!?]/.test(after) ? ' ' : '';
  const joined = `${before}${lead}${insert}${trail}`;
  return { text: joined + after, caret: joined.length };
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
