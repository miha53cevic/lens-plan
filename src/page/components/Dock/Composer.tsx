// All typing is here. Three modes, a title row on top saying which: the message (no title: chips for what goes
// with it), a new comment on what was picked in the plan (Enter adds it), or a queued comment being edited
// from its pin or its row (Enter saves). Esc or × goes back to the message, which was kept as typed. The
// queued comments' list lives in the same card, above the text, while the comments chip has it unfolded.
import { ArrowUp, ChevronDown, ChevronUp, MessageSquare, Pencil, SquareCheck, Trash2, X } from 'lucide-react';
import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Button } from '../../../ui/Button.tsx';
import { IconButton } from '../../../ui/IconButton.tsx';
import { Roll } from '../../../ui/Roll.tsx';
import { cn } from '../../../ui/cn.ts';
import { morphHeight, popIn, riseIn } from '../../../ui/motion.ts';
import { tipAttrs } from '../../../ui/Tip.tsx';
import { changedAnswers } from '../../../shared/answers.ts';
import {
  addComment,
  cancelEdit,
  cancelPick,
  removeComment,
  saveEdit,
  send,
  setEditText,
  setMessage,
  setPickText,
  setTrayOpen,
  showDrawer,
  hasFeedback,
} from '../../actions.ts';
import { useAgent } from '../../hooks/useAgent.ts';
import { usePlanner } from '../../store.ts';
import { CommentList } from './CommentTray.tsx';
import { MicButton, useVoiceOn, useVoiceRow, VoiceRow, VoiceText } from './Voice.tsx';
import { getState } from '../../store.ts';

/** The card: the list (when unfolded) and the mode's own part share its border and shadow, and while the agent works a
 * light runs round that border (`orbit`) */
const BOX =
  'orbit flex flex-col overflow-hidden rounded-lg border bg-surface shadow-3 [transition:border-color_var(--motion)]';
/** A mode's part of the card */
const PAD = 'flex flex-col gap-2 py-3 pr-3 pl-4';

/** As lens's Ask composer: Enter does the box's job, Shift+Enter is a new line, Esc lets go. */
const keys = (enter: () => void, escape?: () => void) => (event: KeyboardEvent<HTMLTextAreaElement>) => {
  // a take is on: Enter and Esc are its (page/keys.ts), not the box's
  if (getState().voice.phase !== 'idle') return;
  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
    event.preventDefault();
    enter();
  }
  if (event.key === 'Escape' && escape) escape();
};

/** What goes with the message, in the kind's color; a click shows it. */
const Chip = ({
  part,
  className,
  onClick,
  expanded,
  children,
}: {
  part: string;
  className: string;
  onClick: () => void;
  /** A chip that folds something: whether it's unfolded */
  expanded?: boolean;
  children: ReactNode;
}) => (
  <button
    type='button'
    ref={popIn}
    data-part={part}
    aria-expanded={expanded}
    className={cn(
      'inline-flex items-center gap-1 rounded-full bg-surface-2 px-2 text-xs leading-[1.6] motion-colors hover:bg-hover-bg aria-expanded:bg-selected-bg',
      className,
    )}
    onClick={onClick}
  >
    {children}
  </button>
);

/** The mode's title row: what the box is for, and × (or Esc) back to the message. */
const ModeTitle = ({ onBack, children }: { onBack: () => void; children: ReactNode }) => (
  <span className='-mt-1 -mr-1 flex min-w-0 items-center gap-2'>
    <span data-part='composer-mode' className='min-w-0 flex-1 truncate text-xs'>
      {children}
    </span>
    <KeptMessage />
    <IconButton size='sm' label='Back to the message' shortcut='Esc' data-part='composer-back' onClick={onBack}>
      <X size={14} />
    </IconButton>
  </span>
);

/** The message waits while a comment is written: said only when there is one. */
function KeptMessage() {
  const kept = usePlanner((state) => Boolean(state.message.trim()));
  return kept ? <span className='flex-none text-2xs text-faint'>Your message is kept</span> : null;
}

const Hint = ({ children }: { children: ReactNode }) => <span className='flex-1 text-2xs text-faint'>{children}</span>;

function EditMode() {
  const editing = usePlanner((state) => state.editing)!;
  const voiceOn = useVoiceOn('edit');
  const voiceRow = useVoiceRow('edit');
  const queue = usePlanner((state) => state.view?.state.queue ?? []);
  const at = queue.findIndex((comment) => comment.id === editing.id);
  const comment = queue[at];
  return (
    <div ref={riseIn} className={PAD}>
      <ModeTitle onBack={cancelEdit}>
        <Pencil size={12} className='mr-2 inline align-[-2px] text-accent' />
        <span className='font-medium text-text'>Editing comment {at + 1}</span>
        <span className='text-muted'> on “{comment?.target.label}”</span>
      </ModeTitle>
      <VoiceText
        box='edit'
        name='edit-text'
        rows={2}
        bare
        autoFocus
        readOnly={voiceOn}
        value={editing.text}
        onChange={(event) => setEditText(event.target.value)}
        onKeyDown={keys(() => void saveEdit(), cancelEdit)}
      />
      <span className='flex items-center gap-2'>
        <VoiceRow target='edit' />
        {!voiceRow && <Hint>Enter saves · Esc cancels</Hint>}
        <MicButton target='edit' />
        <Button size='xs' variant='ghost' data-part='delete-comment' onClick={() => void removeComment(editing.id)}>
          <Trash2 size={12} /> Delete
        </Button>
        <Button size='xs' variant='primary' data-part='save-comment' onClick={() => void saveEdit()}>
          Save
        </Button>
      </span>
    </div>
  );
}

function PickMode() {
  const pick = usePlanner((state) => state.pick)!;
  const next = usePlanner((state) => (state.view?.state.queue.length ?? 0) + 1);
  const voiceOn = useVoiceOn('pick');
  const voiceRow = useVoiceRow('pick');
  return (
    <div ref={riseIn} className={PAD}>
      <ModeTitle onBack={cancelPick}>
        <MessageSquare size={12} className='mr-2 inline align-[-2px] text-accent' />
        <span className='font-medium text-text'>New comment {next}</span>
        <span className='text-muted'> on “{pick.target.label}”</span>
      </ModeTitle>
      {pick.target.quote && (
        <blockquote className='m-0 line-clamp-2 border-l-2 border-line-strong pl-2 text-xs text-muted'>
          {pick.target.quote}
        </blockquote>
      )}
      <VoiceText
        box='pick'
        name='pick-text'
        rows={2}
        bare
        autoFocus
        placeholder='What should change here?'
        readOnly={voiceOn}
        value={pick.text}
        onChange={(event) => setPickText(event.target.value)}
        onKeyDown={keys(() => void addComment(), cancelPick)}
      />
      <span className='flex items-center gap-2'>
        <VoiceRow target='pick' />
        {!voiceRow && <Hint>Enter adds · Esc cancels</Hint>}
        <MicButton target='pick' />
        <Button
          size='xs'
          variant='primary'
          data-part='add-comment'
          disabled={!pick.text.trim()}
          onClick={() => void addComment()}
        >
          Add comment
        </Button>
      </span>
    </div>
  );
}

function MessageMode() {
  const message = usePlanner((state) => state.message);
  const busy = usePlanner((state) => state.busy);
  const comments = usePlanner((state) => state.view?.state.queue.length ?? 0);
  const listed = usePlanner((state) => state.trayOpen);
  // only what changed since the last send counts: the rest went already (and goes again, unchanged)
  const answers = usePlanner(
    (state) => changedAnswers(state.decisions, state.answers, state.view?.state.sentAnswers ?? {}).length,
  );
  const sentBefore = usePlanner((state) => Object.keys(state.view?.state.sentAnswers ?? {}).length > 0);
  const something = usePlanner(hasFeedback);
  // what's sent now waits until the agent is through with the last one: the box says so, where it's typed
  const working = useAgent().agent === 'working';
  const voiceOn = useVoiceOn('message');
  const voiceRow = useVoiceRow('message');
  return (
    <div ref={riseIn} className={PAD}>
      <VoiceText
        box='message'
        name='message'
        rows={2}
        bare
        readOnly={voiceOn}
        placeholder={
          working
            ? 'The agent is on your last message · what you send now waits in line'
            : 'Message the agent · comments and answers go along'
        }
        value={message}
        onChange={(event) => setMessage(event.target.value)}
        // Enter sends, Shift+Enter is a new line. Enter never builds.
        onKeyDown={keys(() => void send('feedback'))}
      />
      {/* the toolbar: what goes along, then Send; the text above takes the full width */}
      <div className='flex items-center gap-2'>
        <VoiceRow target='message' />
        <div data-part='send-chips' className={cn('flex min-w-0 flex-1 flex-wrap gap-2', voiceRow && 'hidden')}>
          {answers > 0 && (
            <Chip part='chip-decisions' className='text-add' onClick={() => showDrawer('decisions')}>
              <SquareCheck size={12} />
              <Roll value={answers} /> {sentBefore ? 'changed ' : ''}
              {answers === 1 ? 'decision' : 'decisions'}
            </Chip>
          )}
          {comments > 0 && (
            <Chip part='chip-comments' className='text-accent' expanded={listed} onClick={() => setTrayOpen(!listed)}>
              <MessageSquare size={12} />
              <Roll value={comments} /> {comments === 1 ? 'comment' : 'comments'}
              {listed ? <ChevronDown size={12} /> : <ChevronUp size={12} />}
            </Chip>
          )}
        </div>
        <MicButton target='message' />
        <button
          type='button'
          data-part='send'
          aria-label='Send'
          {...tipAttrs('Send (Enter in the box)', { shortcut: '⌘↵', side: 'end' })}
          disabled={busy || !something || voiceOn}
          className='inline-grid size-control-sm flex-none place-items-center rounded-full bg-accent text-accent-fg motion-colors not-disabled:hover:bg-[color-mix(in_oklab,var(--accent)_88%,var(--text))] disabled:bg-surface-2 disabled:text-faint'
          onClick={() => void send('feedback')}
        >
          <ArrowUp size={15} strokeWidth={2.5} />
        </button>
      </div>
    </div>
  );
}

export function Composer() {
  const mode = usePlanner((state) => (state.editing ? 'edit' : state.pick ? 'comment' : 'message'));
  const listed = usePlanner((state) => (state.trayOpen ? (state.view?.state.queue.length ?? 0) : 0));
  const { agent } = useAgent();
  // a new mode or the list folding glides the card to its new height; typing doesn't
  const card = useRef<HTMLDivElement>(null);
  const last = useRef<{ shape: string; height: number } | null>(null);
  const shape = `${mode} ${listed}`;
  useLayoutEffect(() => {
    const element = card.current;
    if (!element) return;
    const was = last.current;
    last.current = { shape, height: element.offsetHeight };
    if (was && was.shape !== shape) morphHeight(element, was.height);
  });
  return (
    <div
      ref={card}
      data-part='composer'
      data-mode={mode}
      data-agent={agent}
      className={cn(
        BOX,
        mode === 'message' ? 'border-line-strong focus-within:border-field-focus' : 'border-field-focus',
      )}
    >
      <CommentList />
      {mode === 'edit' ? <EditMode /> : mode === 'comment' ? <PickMode /> : <MessageMode />}
    </div>
  );
}
