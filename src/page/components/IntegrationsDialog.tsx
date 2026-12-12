// ⋯ → Integrations…: what floorplan can use that you install yourself. Whisper only, for now: its setup as three
// numbered steps (install whisper.cpp, download a model, your words), each folding to one line once it's done. While a
// step waits on the terminal, the dialog asks again every 2 s and when the window comes back, so it moves on by itself.
import { AudioLines, Check, Loader2, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '../../ui/Button.tsx';
import { Choice } from '../../ui/Choice.tsx';
import { CopyCommand } from '../../ui/CopyCommand.tsx';
import { IconButton } from '../../ui/IconButton.tsx';
import { TextArea } from '../../ui/TextArea.tsx';
import { cn } from '../../ui/cn.ts';
import { DIALOG } from '../../ui/dialog.ts';
import type { WhisperStatus } from '../../shared/types.ts';
import {
  BREW_COMMAND,
  buildPrompt,
  knownModel,
  megabytes,
  modelCommand,
  PROMPT_BUDGET,
  RULE_STRIKES,
  WHISPER_MODELS,
  wordsOfText,
} from '../../shared/voice.ts';
import { saveSettings } from '../actions.ts';
import { getState, usePlanner } from '../store.ts';
import { closeIntegrations, loadWhisper, pickModel } from '../voice/actions.ts';
import { MicButton, Notice } from './Dock/Voice.tsx';

/** How often a step waiting on the terminal asks again */
const POLL_MS = 2000;

export function IntegrationsDialog() {
  const open = usePlanner((state) => state.integrationsOpen);
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal?.();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      data-part='integrations'
      open={open && !ref.current?.showModal ? true : undefined}
      onClose={closeIntegrations}
      className={`${DIALOG} w-[min(600px,calc(var(--screen-w)-32px))] overflow-y-auto`}
    >
      {open && <Body />}
    </dialog>
  );
}

function Body() {
  const ready = usePlanner((state) => state.whisper?.state === 'ready');
  const waiting = usePlanner((state) => state.whisper !== null && state.whisper.state !== 'ready');
  // a step waits on the terminal: look again now and then, and as soon as the reader comes back to this window
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void loadWhisper(), POLL_MS);
    const back = () => void loadWhisper();
    window.addEventListener('focus', back);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', back);
    };
  }, [waiting]);
  return (
    <form method='dialog' className='flex flex-col' onSubmit={(event) => event.preventDefault()}>
      <div className='flex items-start gap-3 px-6 pt-5 pb-4'>
        <div className='flex min-w-0 flex-1 flex-col gap-1'>
          <h2 className='m-0 text-lg'>Integrations</h2>
          <span className='text-sm text-muted'>
            Tools floorplan uses that you install yourself. Nothing leaves this Mac.
          </span>
        </div>
        <IconButton size='sm' label='Close' data-part='integrations-close' onClick={closeIntegrations}>
          <X size={14} />
        </IconButton>
      </div>
      <div className='mx-6 mb-2'>
        <Whisper />
      </div>
      <div className='flex items-center justify-end gap-2 px-6 pt-2 pb-5'>
        <span className='min-w-0 flex-1 text-xs text-faint'>
          {ready ? 'Saved as you go.' : 'You can close this and come back: it picks up where you are.'}
        </span>
        <Button data-part='integrations-done' variant='primary' onClick={closeIntegrations}>
          Done
        </Button>
      </div>
    </form>
  );
}

type StepState = 'done' | 'current' | 'todo';

/** One step: a marker on the line, its title, and its one-line summary or, while it's the current one, its body */
function Step({
  n,
  state,
  title,
  summary,
  action,
  last,
  children,
}: {
  n: number;
  state: StepState;
  title: string;
  summary?: ReactNode;
  action?: ReactNode;
  last?: boolean;
  children?: ReactNode;
}) {
  return (
    <li data-step={n} data-state={state} className='grid grid-cols-[24px_minmax(0,1fr)] gap-x-3'>
      <span className='flex flex-col items-center'>
        <span
          className={cn(
            'inline-grid size-6 flex-none place-items-center rounded-full text-xs font-semibold motion-colors',
            state === 'done' && 'bg-accent text-accent-fg',
            state === 'current' && 'border-2 border-accent text-accent',
            state === 'todo' && 'border border-line-strong text-faint',
          )}
        >
          {state === 'done' ? <Check size={14} strokeWidth={3} /> : n}
        </span>
        {!last && <span className={cn('my-1 w-px flex-1', state === 'done' ? 'bg-accent' : 'bg-line')} />}
      </span>
      <div className={cn('flex min-w-0 flex-col gap-3', !last && 'pb-5')}>
        <div className='flex min-h-6 items-center gap-2'>
          <span className={cn('flex-1 text-md font-semibold', state === 'todo' && 'text-faint')}>{title}</span>
          {action}
        </div>
        {summary && state !== 'current' && <div className='-mt-2 text-sm text-muted'>{summary}</div>}
        {state === 'current' && children}
      </div>
    </li>
  );
}

/** A step waiting on the terminal: what for, and that it notices by itself */
function Watching({ what }: { what: string }) {
  const [checking, setChecking] = useState(false);
  return (
    <div
      data-part='whisper-waiting'
      className='flex items-center gap-2 rounded-md bg-surface-2 px-3 py-2 text-sm text-muted'
    >
      <Loader2 size={14} className='spin flex-none' />
      <span className='min-w-0 flex-1'>Waiting for {what}. This updates by itself when it's there.</span>
      <Button
        size='xs'
        variant='ghost'
        data-part='whisper-check'
        disabled={checking}
        onClick={async () => {
          setChecking(true);
          await loadWhisper();
          setChecking(false);
        }}
      >
        Check now
      </Button>
    </div>
  );
}

function Whisper() {
  const whisper = usePlanner((state) => state.whisper);
  const [changing, setChanging] = useState(false);
  const state = whisper?.state;
  const ready = state === 'ready';
  const step1: StepState = state === 'missing' ? 'current' : 'done';
  const step2: StepState = state === 'missing' ? 'todo' : ready && !changing ? 'done' : 'current';
  const step3: StepState = ready ? 'current' : 'todo';
  const [pill, tone] = !whisper
    ? ['Checking…', 'text-muted']
    : ready
      ? ['Ready', 'text-add']
      : state === 'missing'
        ? ['Step 1 of 3', 'text-muted']
        : ['Step 2 of 3', 'text-muted'];
  const installed = whisper?.models.find((model) => model.file === whisper.model);
  return (
    <section data-part='whisper' data-state={state} className='flex flex-col rounded-lg border border-line bg-surface'>
      <div className='flex items-center gap-3 border-b border-line px-5 py-4'>
        <span className='inline-grid size-control-lg flex-none place-items-center rounded-md bg-surface-2 text-accent'>
          <AudioLines size={18} />
        </span>
        <span className='flex min-w-0 flex-1 flex-col'>
          <span className='text-md font-semibold'>Whisper</span>
          <span className='text-sm text-muted'>Talk instead of type: the mic in the composer, or ⌘.</span>
        </span>
        <span
          data-part='whisper-state'
          className={cn(
            'inline-flex items-center gap-1 rounded-full bg-surface-2 px-2 text-xs leading-[1.6] whitespace-nowrap',
            tone,
          )}
        >
          {ready && <Check size={12} />}
          {pill}
        </span>
      </div>

      {whisper && (
        <ol className='m-0 list-none px-5 py-5'>
          <Step
            n={1}
            state={step1}
            title='Install whisper.cpp'
            summary={
              <>
                whisper-cli{whisper.version ? ` ${whisper.version}` : ''}{' '}
                <span className='text-faint'>· {whisper.cli}</span>
              </>
            }
          >
            <span className='text-sm text-muted'>
              It runs the speech model on your Mac. Install it with Homebrew, in a terminal:
            </span>
            <CopyCommand block command={BREW_COMMAND} />
            <Watching what='whisper-cli' />
            <span className='text-xs text-faint'>No Homebrew? Get it at brew.sh first.</span>
          </Step>

          <Step
            n={2}
            state={step2}
            title='Download a model'
            summary={
              installed && (
                <>
                  {installed.file} <span className='text-faint'>· {megabytes(installed.bytes)}</span>
                </>
              )
            }
            action={
              ready && (
                <Button size='xs' variant='ghost' data-part='model-change' onClick={() => setChanging(!changing)}>
                  {changing ? 'Done' : 'Change'}
                </Button>
              )
            }
          >
            <Models whisper={whisper} />
          </Step>

          <Step n={3} state={step3} title='Your words' last summary='Teach it names and terms it would mishear.'>
            <Words />
            <TryIt />
          </Step>
        </ol>
      )}
    </section>
  );
}

/** The models to pick from: the three we know, and any other .bin found in the folder */
function Models({ whisper }: { whisper: WhisperStatus }) {
  const [picked, setPicked] = useState<string>(whisper.model ?? whisper.downloading?.file ?? WHISPER_MODELS[0].file);
  const have = (file: string) => whisper.models.find((model) => model.file === file);
  const others = whisper.models.filter((model) => !knownModel(model.file));
  const rows = [
    ...WHISPER_MODELS.map((model) => ({
      file: model.file,
      label: model.label,
      hint: model.hint,
      bytes: model.bytes,
      recommended: 'recommended' in model,
    })),
    ...others.map((model) => ({
      file: model.file,
      label: model.file,
      hint: 'in your folder',
      bytes: model.bytes,
      recommended: false,
    })),
  ];
  const current = whisper.model ?? picked;
  const shown = have(picked) ? (whisper.model ?? picked) : picked;
  const downloading = whisper.downloading?.file === picked ? whisper.downloading : null;
  const pick = (file: string) => {
    setPicked(file);
    // one that's here is used at once; another shows how to get it
    if (have(file)) void pickModel(file);
  };
  return (
    <>
      <span className='text-sm text-muted'>Bigger is slower and better with accents. You can add another later.</span>
      <div className='flex flex-col overflow-hidden rounded-md border border-line' role='radiogroup' aria-label='Model'>
        {rows.map((row, index) => (
          <Choice
            key={row.file}
            type='radio'
            name='whisper-model'
            data-model={row.file}
            checked={(have(picked) ? current : picked) === row.file}
            onChange={() => pick(row.file)}
            className={cn('rounded-none', index > 0 && 'border-t border-line')}
            label={
              <>
                {row.label}
                {row.recommended && (
                  <span className='rounded-full bg-selected-bg px-2 text-2xs font-medium text-accent'>Recommended</span>
                )}
              </>
            }
            hint={row.hint}
            meta={have(row.file) ? `Installed · ${megabytes(row.bytes)}` : megabytes(row.bytes)}
          />
        ))}
      </div>
      {downloading ? (
        <Progress bytes={downloading.bytes} of={downloading.of} />
      ) : have(picked) ? (
        <span className='text-sm text-muted'>
          Using <span className='text-text'>{shown}</span>.
        </span>
      ) : (
        <>
          <span className='text-sm text-muted'>Run this to download it into {whisper.dir}:</span>
          <CopyCommand block wrap command={modelCommand(picked)} />
          <Watching what='the model' />
        </>
      )}
    </>
  );
}

function Progress({ bytes, of }: { bytes: number; of: number }) {
  const percent = Math.min(100, Math.floor((bytes / of) * 100));
  return (
    <div data-part='model-progress' className='flex flex-col gap-1'>
      <div className='h-1 overflow-hidden rounded-full bg-surface-2'>
        <div
          className='h-full rounded-full bg-accent [transition:width_var(--motion)]'
          style={{ width: `${percent}%` }}
        />
      </div>
      <span className='text-xs text-muted tabular-nums'>
        Downloading… {megabytes(bytes)} of {megabytes(of)} · {percent}%
      </span>
    </div>
  );
}

/** Saved this long after the last keystroke, and when the dialog closes */
const SAVE_AFTER_MS = 500;

function Words() {
  const [text, setText] = useState(() => getState().settings.voiceWords.join('\n'));
  const words = wordsOfText(text);
  const { used, tokens } = buildPrompt(words);
  const left = words.slice(used);
  const pending = useRef<string | null>(null);

  // saved as typed; whatever's still pending goes when the dialog closes
  useEffect(() => {
    if (pending.current === null) return;
    const timer = setTimeout(flush, SAVE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [text]);
  useEffect(() => () => flush(), []);
  function flush() {
    if (pending.current === null) return;
    const next = wordsOfText(pending.current);
    pending.current = null;
    void saveSettings({ voiceWords: next });
  }

  return (
    <div className='flex flex-col gap-2'>
      <label htmlFor='voice-words' className='text-sm text-muted'>
        Names, libraries and terms Whisper wouldn't know, one per line, spelled as they should come out. They go with
        every take; the top ones first.
      </label>
      <div className='rounded-md border border-line-strong bg-surface px-3 py-2 focus-within:border-field-focus'>
        <TextArea
          bare
          rows={5}
          id='voice-words'
          name='voice-words'
          placeholder={'Zustand\nuseEffect\nČević'}
          value={text}
          onChange={(event) => {
            pending.current = event.target.value;
            setText(event.target.value);
          }}
        />
      </div>
      <div className='flex items-center gap-3'>
        <div className='h-1 flex-1 overflow-hidden rounded-full bg-surface-2'>
          <div
            className={cn('h-full rounded-full', left.length ? 'bg-danger' : 'bg-accent')}
            style={{ width: `${Math.min(100, (tokens / PROMPT_BUDGET) * 100)}%` }}
          />
        </div>
        <span
          data-part='words-count'
          className={cn('text-xs tabular-nums', left.length ? 'text-danger' : 'text-muted')}
        >
          {words.length} {words.length === 1 ? 'word' : 'words'}
          {left.length > 0 && ` · Whisper won't see the last ${left.length}`}
        </span>
      </div>
      {left.length > 0 && (
        <span data-part='words-left' className='text-xs text-muted'>
          Not heard: {left.slice(0, 6).join(', ')}
          {left.length > 6 ? '…' : ''}. Move the ones that matter up.
        </span>
      )}
      <Rules />
    </div>
  );
}

/** The fixes picked on doubtful words, which later takes get by themselves: each can go */
function Rules() {
  const rules = usePlanner((state) => state.settings.voiceRules);
  if (!rules.length) return null;
  return (
    <div data-part='voice-rules' className='flex flex-col gap-1 pt-2'>
      <span className='text-sm text-muted'>
        Fixes you picked, applied to later takes. One undone {RULE_STRIKES} times is only suggested; so is a single
        dictionary word.
      </span>
      <ul className='m-0 flex list-none flex-wrap gap-2 p-0'>
        {rules.map((rule) => (
          <li
            key={rule.heard}
            data-rule={rule.heard}
            className={cn(
              'inline-flex items-center gap-1 rounded-full bg-surface-2 py-0.5 pr-0.5 pl-2 text-xs',
              rule.undone >= RULE_STRIKES && 'text-muted',
            )}
          >
            “{rule.heard}” → <span className='font-medium'>{rule.word}</span>
            <IconButton
              size='sm'
              label={`Forget “${rule.heard}”`}
              data-part='rule-delete'
              onClick={() => void saveSettings({ voiceRules: rules.filter((item) => item !== rule) })}
            >
              <X size={12} />
            </IconButton>
          </li>
        ))}
      </ul>
    </div>
  );
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Try it: a take whose text shows here, with the reader's words marked; the composer's own mic and microphone menu */
function TryIt() {
  const voice = usePlanner((state) => (state.voice.target === 'try' ? state.voice : null));
  const result = usePlanner((state) => state.tryResult);
  const words = usePlanner((state) => state.settings.voiceWords);
  const model = usePlanner((state) => state.whisper?.model);
  const device = usePlanner((state) => {
    const { deviceId } = state.voice;
    if (!deviceId) return state.defaultMic || 'the system default';
    return state.mics.find((mic) => mic.id === deviceId)?.label || 'the picked microphone';
  });
  const phase = voice?.phase ?? 'idle';
  const known = words.length
    ? new RegExp(`(?<![\\p{L}\\p{N}])(${words.map(escape).join('|')})(?![\\p{L}\\p{N}])`, 'giu')
    : null;
  const parts = result ? (known ? result.text.split(known) : [result.text]) : [];
  const heard = parts.filter((_, index) => index % 2 === 1).length;
  return (
    <div data-part='try' className='flex flex-col gap-2 rounded-md border border-line p-3'>
      <div className='flex items-center gap-3'>
        <span className='min-w-0 flex-1 text-sm'>
          <span className='font-semibold'>Try it</span>
          <span className='text-muted'>
            {phase === 'recording'
              ? ` · recording from ${device}…`
              : phase === 'starting'
                ? ' · waiting for the microphone…'
                : phase === 'transcribing'
                  ? ' · transcribing…'
                  : ` · say a sentence with one of your words (${device})`}
          </span>
        </span>
        {phase === 'recording' && <span className='dot pulse [--dot:var(--danger)]' />}
        <MicButton target='try' />
      </div>
      {phase === 'idle' && voice?.notice && <Notice />}
      {result && phase === 'idle' && (
        <span data-part='try-result' className='rounded-sm bg-surface-2 px-3 py-2 text-sm'>
          “
          {parts.map((part, index) =>
            index % 2 === 1 ? (
              <mark
                key={index}
                className='rounded-xs bg-[color-mix(in_oklab,var(--add)_var(--tint-strong),transparent)] px-1 text-text'
              >
                {part}
              </mark>
            ) : (
              part
            ),
          )}
          ”
          <span className='block pt-1 text-xs text-muted'>
            {(result.ms / 1000).toFixed(1)} s{model ? ` · ${model}` : ''}
            {words.length > 0 && (heard ? ' · your words were heard' : ' · none of your words in it')}
          </span>
          {result.unsure.length > 0 && (
            <span data-part='try-unsure' className='block text-xs text-muted'>
              Not sure of: {result.unsure.map((word) => `“${word}”`).join(', ')}
            </span>
          )}
        </span>
      )}
    </div>
  );
}
