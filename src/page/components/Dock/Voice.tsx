// Voice in the composer: the mic button with its microphone menu (left of Send, Add or Save), and the row
// that takes the toolbar's place while a take is on: the timer and the level, or what happened.
import { Check, ChevronDown, Loader2, Mic, MicOff, Plus, RotateCcw, Settings2, Undo2, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type RefObject } from 'react';
import { Button } from '../../../ui/Button.tsx';
import { IconButton } from '../../../ui/IconButton.tsx';
import { Kbd } from '../../../ui/Kbd.tsx';
import { MenuPanel } from '../../../ui/Menu.tsx';
import { cn } from '../../../ui/cn.ts';
import { tipAttrs } from '../../../ui/Tip.tsx';
import { cssPx } from '../../../ui/zoom.ts';
import { TextArea } from '../../../ui/TextArea.tsx';
import { suggestFixes } from '../../../shared/voice.ts';
import { usePlanner, type VoiceBox, type VoiceMark, type VoiceTarget } from '../../store.ts';
import {
  addMarkWord,
  caretAt,
  dismissVoiceNotice,
  fixMark,
  keepMark,
  openMark,
  undoFix,
  onLevel,
  openIntegrations,
  pickMic,
  refreshMics,
  retryVoice,
  toggleVoice,
} from '../../voice/actions.ts';

/** The take is on and it's this box's: the box is read-only, the row shows */
export const useVoiceOn = (target: VoiceTarget): boolean =>
  usePlanner((state) => state.voice.phase !== 'idle' && state.voice.target === target);

/** VoiceRow has something to show in this mode's toolbar: what's usually there steps aside */
export const useVoiceRow = (target: VoiceTarget): boolean =>
  usePlanner((state) =>
    state.voice.phase === 'idle'
      ? state.voice.notice !== null || (state.openMark !== null && state.marks?.box === target)
      : state.voice.target === target,
  );

/** The row under the box while a take is on, or a notice is up; null otherwise (the toolbar's own content shows). */
export function VoiceRow({ target }: { target: VoiceTarget }) {
  const voice = usePlanner((state) => state.voice);
  const mine = voice.target === target;
  if (voice.phase === 'idle')
    return voice.notice && voice.target !== 'try' ? <Notice /> : target !== 'try' ? <MarkRow box={target} /> : null;
  if (!mine) return null;
  if (voice.phase === 'recording') return <Recording />;
  return (
    <span data-part='voice-row' className='flex min-w-0 flex-1 items-center gap-2 text-xs text-muted'>
      <Loader2 size={12} className='spin' />
      {voice.phase === 'starting' ? 'Waiting for the microphone…' : 'Transcribing…'}
      <span className='ml-auto flex-none text-2xs text-faint'>
        <Kbd combo='Esc' size='sm' /> discard
      </span>
    </span>
  );
}

export function Notice() {
  const notice = usePlanner((state) => state.voice.notice)!;
  return (
    <span data-part='voice-notice' className='flex min-w-0 flex-1 items-center gap-2 text-xs text-muted'>
      <span className='min-w-0 flex-1'>{notice.text}</span>
      {notice.retry && (
        <Button size='xs' data-part='voice-retry' onClick={retryVoice}>
          <RotateCcw size={12} /> Try again
        </Button>
      )}
      {notice.setup && (
        <Button size='xs' onClick={openIntegrations}>
          <Settings2 size={12} /> Set up
        </Button>
      )}
      <IconButton size='sm' label='Dismiss' data-part='voice-dismiss' onClick={dismissVoiceNotice}>
        <X size={12} />
      </IconButton>
    </span>
  );
}

function Recording() {
  const startedAt = usePlanner((state) => state.voice.startedAt);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  return (
    <span data-part='voice-row' className='flex min-w-0 flex-1 items-center gap-2'>
      <span className='dot pulse [--dot:var(--danger)]' />
      {/* past 4:30 the timer warns: it stops by itself at 5:00 */}
      <span data-part='voice-time' className={cn('text-xs tabular-nums', seconds >= 270 && 'text-risk')}>
        {time}
      </span>
      <Meter />
      <span className='ml-auto flex-none text-2xs text-faint'>
        <Kbd combo='↵' size='sm' /> done · <Kbd combo='Esc' size='sm' /> discard
      </span>
    </span>
  );
}

const BARS = 24;

/** The last moments' levels, newest on the right; drawn straight to the DOM, not through React */
function Meter() {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const levels: number[] = Array(BARS).fill(0);
    return onLevel((level) => {
      levels.shift();
      levels.push(level);
      const bars = ref.current?.children;
      if (!bars) return;
      levels.forEach((value, index) => {
        (bars[index] as HTMLElement).style.height = `${Math.max(2, Math.round(value * 16))}px`;
      });
    });
  }, []);
  return (
    <span ref={ref} data-part='voice-meter' className='flex h-4 flex-none items-center gap-[2px]' aria-hidden>
      {Array.from({ length: BARS }, (_, index) => (
        <span key={index} className='h-[2px] w-[2px] rounded-full bg-accent' />
      ))}
    </span>
  );
}

/** The mic, and beside it the microphone menu. Whisper not set up: dimmed, and a click opens Integrations. */
export function MicButton({ target }: { target: VoiceTarget }) {
  const phase = usePlanner((state) => (state.voice.target === target ? state.voice.phase : 'idle'));
  const otherBusy = usePlanner((state) => state.voice.phase !== 'idle' && state.voice.target !== target);
  const ready = usePlanner((state) => state.whisper?.state === 'ready');
  const blocked = usePlanner((state) => state.voice.blocked);
  const menu = useRef<HTMLDivElement>(null);
  const recording = phase === 'recording';
  const waiting = phase === 'starting' || phase === 'transcribing';
  const label = recording
    ? 'Stop and transcribe'
    : !ready
      ? 'Dictate · set up Whisper first'
      : blocked === 'missing'
        ? 'No microphone found'
        : 'Dictate';

  const openMenu = (button: HTMLElement) => {
    const panel = menu.current;
    if (!panel) return;
    void refreshMics();
    // the composer sits at the bottom: the menu opens upward, lined up with the button's right edge
    const rect = button.getBoundingClientRect();
    panel.style.top = 'auto';
    panel.style.left = 'auto';
    panel.style.bottom = cssPx(window.innerHeight - rect.top) + 6 + 'px';
    panel.style.right = Math.max(8, cssPx(window.innerWidth - rect.right)) + 'px';
    panel.showPopover?.();
  };

  return (
    <span className='flex flex-none items-center'>
      <button
        type='button'
        data-part='mic'
        data-state={recording ? 'recording' : waiting ? 'waiting' : !ready ? 'setup' : (blocked ?? 'ready')}
        aria-label={label}
        aria-pressed={recording}
        disabled={waiting || otherBusy}
        {...tipAttrs(label, { shortcut: '⌘.', side: 'end' })}
        className={cn(
          'inline-grid size-control-sm place-items-center rounded-full motion-colors disabled:opacity-50',
          recording
            ? 'bg-danger text-accent-fg'
            : ready && !blocked
              ? 'text-muted not-disabled:hover:bg-hover-bg not-disabled:hover:text-text'
              : 'text-faint not-disabled:hover:bg-hover-bg not-disabled:hover:text-muted',
        )}
        onClick={() => void toggleVoice(target)}
      >
        {waiting ? (
          <Loader2 size={15} className='spin' />
        ) : blocked && ready && !recording ? (
          <MicOff size={15} />
        ) : (
          <Mic size={15} />
        )}
      </button>
      <button
        type='button'
        data-part='mic-menu'
        aria-label='Microphone'
        aria-haspopup='menu'
        disabled={!ready || phase !== 'idle' || otherBusy}
        className='inline-grid h-control-sm w-4 place-items-center rounded-sm text-faint motion-colors not-disabled:hover:text-text disabled:opacity-40'
        onClick={(event) => openMenu(event.currentTarget)}
      >
        <ChevronDown size={12} />
      </button>
      <MicMenu panelRef={menu} />
    </span>
  );
}

const ROW =
  'flex w-full items-center gap-2 rounded-md px-2 py-1 text-left not-disabled:hover:bg-hover-bg focus-visible:bg-hover-bg focus-visible:-outline-offset-2';

function MicMenu({ panelRef }: { panelRef: RefObject<HTMLDivElement | null> }) {
  const mics = usePlanner((state) => state.mics);
  const defaultMic = usePlanner((state) => state.defaultMic);
  const deviceId = usePlanner((state) => state.voice.deviceId);
  const named = mics.filter((mic) => mic.label);
  const pick = (id: string | null) => {
    pickMic(id);
    panelRef.current?.hidePopover?.();
  };
  const row = (id: string | null, label: string, sub?: string) => (
    <button
      key={id ?? 'default'}
      type='button'
      role='menuitemradio'
      data-mic={id ?? 'default'}
      aria-checked={deviceId === id}
      className={ROW}
      onClick={() => pick(id)}
    >
      <span className='w-[14px] flex-none text-accent'>{deviceId === id && <Check size={14} />}</span>
      <span className='flex min-w-0 flex-col'>
        <span className='truncate'>{label}</span>
        {sub && <span className='truncate text-xs text-muted'>{sub}</span>}
      </span>
    </button>
  );
  return (
    <MenuPanel panelRef={panelRef} className='w-[280px]'>
      <div data-part='mic-list' className='flex flex-col'>
        <span className='px-2 pt-1 pb-1 text-2xs font-semibold tracking-caps text-faint uppercase'>Microphone</span>
        {row(null, 'System default', defaultMic || undefined)}
        {named.map((mic) => row(mic.id, mic.label))}
        <span className='block px-2 pt-1 text-xs text-faint'>
          {named.length === 0 && mics.length > 0
            ? 'Names show once the mic is allowed.'
            : 'For this tab. A reload goes back to the system default.'}
        </span>
      </div>
    </MenuPanel>
  );
}

// ---- the take's marks ----

const MARK = {
  unsure: 'underline decoration-risk decoration-wavy decoration-[1.5px] underline-offset-[3px]',
  fixed: 'rounded-xs bg-[color-mix(in_oklab,var(--add)_var(--tint),transparent)]',
};

/**
 * A composer box that shows its last take's marks: a layer behind the (transparent) textarea lays the same text
 * out the same way, its words invisible but for the marks; the textarea stays the box. Only while there are marks.
 */
export function VoiceText({ box, ...props }: { box: VoiceBox } & ComponentProps<typeof TextArea>) {
  const marks = usePlanner((state) => (state.marks?.box === box ? state.marks.list : null));
  const open = usePlanner((state) => state.openMark);
  const layer = useRef<HTMLDivElement>(null);
  const text = String(props.value ?? '');
  const follow = (element: HTMLTextAreaElement) => {
    if (layer.current) layer.current.scrollTop = element.scrollTop;
  };
  useLayoutEffect(() => {
    const element = document.querySelector<HTMLTextAreaElement>(`textarea[name="${props.name}"]`);
    if (element) follow(element);
  });
  const caret = (element: HTMLTextAreaElement) => {
    if (element.selectionStart === element.selectionEnd) caretAt(box, element.selectionStart);
  };
  const parts: { text: string; mark?: VoiceMark }[] = [];
  if (marks) {
    let at = 0;
    for (const mark of marks) {
      if (mark.end > text.length || mark.start < at) continue;
      parts.push({ text: text.slice(at, mark.start) }, { text: text.slice(mark.start, mark.end), mark });
      at = mark.end;
    }
    parts.push({ text: text.slice(at) });
  }
  return (
    <div className='relative min-w-0'>
      {marks && (
        <div
          ref={layer}
          aria-hidden
          data-part='voice-marks'
          className='pointer-events-none absolute inset-0 overflow-hidden leading-[1.45] break-words whitespace-pre-wrap text-transparent'
        >
          {parts.map((part, index) =>
            part.mark ? (
              <span
                key={index}
                data-mark={part.mark.id}
                data-kind={part.mark.kind}
                className={cn(
                  MARK[part.mark.kind],
                  part.mark.id === open &&
                    (part.mark.kind === 'fixed'
                      ? 'ring-1 ring-add'
                      : 'rounded-xs bg-[color-mix(in_oklab,var(--risk)_var(--tint),transparent)]'),
                )}
              >
                {part.text}
              </span>
            ) : (
              <span key={index}>{part.text}</span>
            ),
          )}
          {/* a last empty line still takes its height, as the textarea's does */}
          {'\u200b'}
        </div>
      )}
      <TextArea
        {...props}
        className={cn('relative', props.className)}
        onScroll={(event) => {
          follow(event.currentTarget);
          props.onScroll?.(event);
        }}
        onSelect={(event) => {
          caret(event.currentTarget);
          props.onSelect?.(event);
        }}
        onClick={(event) => {
          caret(event.currentTarget);
          props.onClick?.(event);
        }}
      />
    </div>
  );
}

/** The open mark's fixes, in the toolbar's place: your word, Keep, Add to my words; for a rule's change, Undo */
function MarkRow({ box }: { box: VoiceBox }) {
  const mark = usePlanner((state) =>
    state.marks?.box === box ? state.marks.list.find((item) => item.id === state.openMark) : undefined,
  );
  const text = usePlanner((state) =>
    box === 'message' ? state.message : box === 'pick' ? (state.pick?.text ?? '') : (state.editing?.text ?? ''),
  );
  const words = usePlanner((state) => state.settings.voiceWords);
  const rules = usePlanner((state) => state.settings.voiceRules);
  if (!mark) return null;
  const said = text.slice(mark.start, mark.end);
  const fixes = mark.kind === 'unsure' ? suggestFixes(said, words, rules) : [];
  return (
    <span data-part='mark-row' data-kind={mark.kind} className='flex min-w-0 flex-1 flex-wrap items-center gap-2'>
      <span className='min-w-0 truncate text-xs text-muted'>
        <span className='font-medium text-text'>“{said}”</span> ·{' '}
        {mark.kind === 'fixed'
          ? `heard “${mark.heard}”, changed by a fix you taught it`
          : `Whisper was ${Math.round((mark.p ?? 0) * 100)}% sure`}
      </span>
      {mark.kind === 'unsure' ? (
        <>
          {fixes.map((word) => (
            <Button key={word} size='xs' variant='primary' data-fix={word} onClick={() => fixMark(mark.id, word)}>
              {word}
            </Button>
          ))}
          <Button size='xs' data-part='mark-keep' onClick={() => keepMark(mark.id)}>
            Keep
          </Button>
          <Button size='xs' variant='ghost' data-part='mark-add' onClick={() => addMarkWord(mark.id)}>
            <Plus size={12} /> Add to my words
          </Button>
        </>
      ) : (
        <Button size='xs' data-part='mark-undo' onClick={() => undoFix(mark.id)}>
          <Undo2 size={12} /> Undo, it said “{mark.heard}”
        </Button>
      )}
      <IconButton size='sm' label='Close' data-part='mark-close' className='ml-auto' onClick={() => openMark(null)}>
        <X size={12} />
      </IconButton>
    </span>
  );
}
