// The dock, floating at the bottom of the pane over the plan: the agent's state as a tab on the composer (or a
// reply's peek in its place), and the composer, where everything is typed and the comments queued for the next send are listed. A
// closed plan has none of it: one line says so and how to reopen it, with the tab on it while the agent builds it.
// Folded (h, or a click on the tab), the composer hops and drops past the pane's bottom edge (actions.ts foldDock),
// and a see-through handle takes its place there (DockSheet); unfolded, it springs back up.
import { useLayoutEffect, useRef } from 'react';
import { CopyCommand } from '../../../ui/CopyCommand.tsx';
import { springUp } from '../../../ui/motion.ts';
import { cssPx } from '../../../ui/zoom.ts';
import { cn } from '../../../ui/cn.ts';
import { closed } from '../../actions.ts';
import { useAgent } from '../../hooks/useAgent.ts';
import { usePlanner } from '../../store.ts';
import { AgentTab } from './AgentTab.tsx';
import { Composer } from './Composer.tsx';
import { DockSheet } from './DockSheet.tsx';
import { ReplyPeek } from './ReplyPeek.tsx';

/** The dock's column: centred, never wider than the pane leaves */
const COLUMN = 'pointer-events-auto flex w-[min(560px,100%)] flex-col gap-2';

function Closed({ agent }: { agent: string }) {
  const view = usePlanner((state) => state.view);
  if (!view) return null;
  const built = view.state.status === 'built';
  return (
    <div
      data-part='dock-closed'
      data-agent={agent}
      className='orbit flex flex-wrap items-center gap-2 rounded-lg border border-line bg-raised px-3 py-2 text-xs text-muted shadow-2'
    >
      <span className={cn('dot', built ? '[--dot:var(--add)]' : '[--dot:var(--faint)]')} />
      <span className='flex-1'>
        {built ? 'Built' : 'Ended'} at rev {view.state.revision}. Reopen with
      </span>
      <CopyCommand command={`floorplan open ${view.name}`} />
    </div>
  );
}

export function Dock() {
  const hasPlan = usePlanner((state) => state.view !== null);
  const isClosed = usePlanner((state) => closed(state.view));
  const peeking = usePlanner((state) => state.unseenReplies > 0);
  const folded = usePlanner((state) => state.settings.dockFolded && !closed(state.view));
  const { agent } = useAgent();
  const column = useRef<HTMLDivElement>(null);
  // unfolded: the composer springs up from past the pane's bottom edge, where it dropped to
  const was = useRef(folded);
  useLayoutEffect(() => {
    const unfolded = was.current && !folded;
    was.current = folded;
    const element = column.current;
    const pane = element?.closest('[data-part="dock"]')?.parentElement;
    if (!unfolded || !element || !pane) return;
    springUp(element, cssPx(pane.getBoundingClientRect().bottom - element.getBoundingClientRect().top) + 8);
  });
  if (!hasPlan) return null;
  return (
    <div
      data-part='dock'
      data-agent={agent}
      data-folded={folded || undefined}
      className='dock pointer-events-none absolute inset-x-0 z-(--z-sticky) flex justify-center px-4'
    >
      {folded ? (
        <DockSheet />
      ) : (
        <div ref={column} data-part='dock-column' className={COLUMN}>
          {isClosed ? (
            <>
              {agent === 'working' && <AgentTab closed />}
              <Closed agent={agent} />
            </>
          ) : (
            <>
              {/* a reply takes the tab's place: it grows out of it, and folds back into it */}
              {peeking ? <ReplyPeek /> : <AgentTab />}
              <Composer />
            </>
          )}
        </div>
      )}
    </div>
  );
}
