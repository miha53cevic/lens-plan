import { Power } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../ui/Button.tsx';
import { CopyCommand } from '../../ui/CopyCommand.tsx';
import { fadeIn } from '../../ui/motion.ts';
import { usePlanner } from '../store.ts';
import { frameStart } from '../timings.ts';
import { PlanSkeleton } from './PlannerSkeleton.tsx';

/** How long a new frame may take to say painted before it's shown anyway (a plan whose page broke) */
const READY_WITHIN_MS = 5000;
/** A new frame not painted by then is slow (a plan pulling CDN scripts): the old one dims and the loading line shows */
const SLOW_AFTER_MS = 250;

// scripts run and the plan's own popups open; no same origin, so it can't reach the page or the API
const SANDBOX = 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox';
// while the drawer's edge is dragged the frame lets the pointer through, or it would swallow the drag
const FRAME = 'absolute inset-0 size-full border-0 bg-bg [body:has([data-dragging])_&]:pointer-events-none';

/** After End plan, as lens's Ended page: what happened, what was kept, how to come back. */
function Ended({ name, file, onShow }: { name: string; file: string; onShow: () => void }) {
  return (
    <div
      data-part='ended'
      className='grid max-w-[460px] content-center justify-items-center gap-3 place-self-center p-6 text-center'
    >
      <Power size={22} className='text-muted' />
      <h2 className='m-0 text-xl'>This plan is ended</h2>
      <span className='text-muted'>
        The agent stopped listening. The plan and its conversation stay in <code>{file}</code>.
      </span>
      <span className='text-sm text-muted'>To pick it up again:</span>
      <CopyCommand command={`floorplan open ${name}`} />
      <Button variant='ghost' size='sm' data-part='show-ended' onClick={onShow}>
        Show the plan
      </Button>
    </div>
  );
}

const LoadingLine = () => (
  <span data-part='loading' className='loading-line' aria-hidden>
    <span />
  </span>
);

type Frame = { key: string; src: string; title: string };

/**
 * The open plan in a sandboxed frame. A new revision, or another plan, is a new frame (its `key`):
 * it loads unseen over the one shown until its SDK has applied init and painted, then takes its place
 * whole. Past SLOW_AFTER_MS the old one dims and the loading line runs. With
 * nothing to show behind it (the first plan this tab shows) a plan's skeleton stands in.
 */
export function PlanFrame() {
  const view = usePlanner((state) => state.view);
  const loaded = usePlanner((state) => state.loaded);
  const frameReady = usePlanner((state) => state.frameReady);
  const [shown, setShown] = useState<string | null>(null);
  // the last frame that was ready, kept on screen while the next one loads
  const last = useRef<Frame | null>(null);
  const [late, setLate] = useState<string | null>(null);
  const [slow, setSlow] = useState<string | null>(null);
  // another plan took the last one's place: the old frame stays under the new one while it fades in
  const fading = useRef<{ from: Frame; to: string } | null>(null);
  const current = useRef<HTMLIFrameElement>(null);
  const [, settled] = useState(0);

  // a rebuilt asset is a new frame too, with no new revision: the HTML, and so the changed-since marks, are the same
  const src = view
    ? `/plan/${encodeURIComponent(view.name)}.html?rev=${view.state.revision}&assets=${view.assets}`
    : null;
  const key = view ? `${view.name}@${src}` : null;
  // for the timings: from when the frame goes in to its SDK's ready
  useEffect(() => {
    if (key) frameStart(key);
  }, [key]);
  useEffect(() => {
    if (!key || frameReady === key) return;
    const timers = [setTimeout(() => setSlow(key), SLOW_AFTER_MS), setTimeout(() => setLate(key), READY_WITHIN_MS)];
    return () => timers.forEach(clearTimeout);
  }, [key, frameReady]);
  const isReady = Boolean(key) && (frameReady === key || late === key);
  useLayoutEffect(() => {
    const fade = fading.current;
    if (!fade || fade.to !== key || !isReady) return;
    const done = () => {
      if (fading.current !== fade) return;
      fading.current = null;
      settled((n) => n + 1);
    };
    const animation = fadeIn(current.current);
    if (animation) void animation.finished.then(done, done);
    else done();
  }, [key, isReady]);

  // the first ask for the plans hasn't come back: nothing to say yet, not "no plans"
  if (!loaded) {
    return (
      <div className='relative min-h-0 min-w-0'>
        <PlanSkeleton />
      </div>
    );
  }
  if (!view || !src || !key) {
    last.current = null;
    return (
      <div
        data-part='empty'
        className='grid max-w-[420px] content-center justify-items-center gap-3 place-self-center p-6 text-center'
      >
        <h2 className='m-0 text-xl'>No plans yet</h2>
        <span className='text-muted'>
          Ask your agent for one. It writes the plan here and listens for what you say.
        </span>
        <CopyCommand command='/floorplan <what to plan>' />
      </div>
    );
  }
  if (view.state.status === 'ended' && shown !== view.name) {
    last.current = null;
    return <Ended name={view.name} file={view.file} onShow={() => setShown(view.name)} />;
  }

  const ready = isReady;
  if (ready && last.current?.key !== key) {
    // a new revision of the same plan swaps at once, where the reader was; another plan fades in
    fading.current = last.current && last.current.title !== view.name ? { from: last.current, to: key } : null;
    last.current = { key, src, title: view.name };
  }
  const outgoing = ready && fading.current?.to === key ? fading.current.from : null;
  const behind = !ready && last.current && last.current.key !== key ? last.current : outgoing;
  // a quick swap shows nothing in between; only a slow one dims the old frame and shows the line
  const waiting = !ready && slow === key;
  const frames = [...(behind ? [{ ...behind, current: false }] : []), { key, src, title: view.name, current: true }];
  return (
    <div className='relative min-h-0 min-w-0'>
      {/* one keyed list, the frame shown first: React keeps it where it is, as a moved frame would load again */}
      {frames.map((frame) => (
        <iframe
          key={frame.key}
          ref={frame.current ? current : undefined}
          data-part={frame.current ? 'frame' : 'frame-behind'}
          data-key={frame.key}
          title={frame.title}
          src={frame.src}
          sandbox={SANDBOX}
          tabIndex={frame.current ? undefined : -1}
          className={
            frame.current
              ? `${FRAME} ${ready ? '' : 'pointer-events-none opacity-0'}`
              : `${FRAME} pointer-events-none ${waiting ? 'opacity-45' : ''} [transition:opacity_var(--motion)]`
          }
        />
      ))}
      {!ready && (behind ? waiting && <LoadingLine /> : <PlanSkeleton />)}
    </div>
  );
}
