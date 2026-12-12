// The top bar's way into the drawer: two joined icon buttons, Chat and Decisions. A click opens the drawer
// on that side, or closes it when it's the side shown (as 1 and 2 do). Decisions carries how many are
// open; Chat carries nothing: a new reply peeks over the composer instead. Icons alone, so each has a tooltip:
// its name and its key.
import { MessagesSquare, SquareCheck } from 'lucide-react';
import type { ReactNode } from 'react';
import { tipAttrs } from '../../ui/Tip.tsx';
import { answerLabel } from '../../shared/answers.ts';
import { toggleDrawer } from '../actions.ts';
import { usePlanner, type DrawerTab } from '../store.ts';

function Side({
  side,
  label,
  shortcut,
  children,
}: {
  side: DrawerTab;
  label: string;
  shortcut: string;
  children: ReactNode;
}) {
  const shown = usePlanner((state) => state.settings.railOpen && state.drawerTab === side);
  return (
    <button
      type='button'
      id={`drawer-${side}`}
      data-part='drawer-toggle'
      data-side={side}
      aria-label={label}
      {...tipAttrs(label, { shortcut, side: 'end' })}
      aria-pressed={shown}
      className='relative grid size-control place-items-center text-muted motion-colors first:rounded-l-md last:rounded-r-md hover:bg-hover-bg hover:text-text aria-pressed:bg-selected-bg aria-pressed:text-text'
      onClick={() => toggleDrawer(side)}
    >
      {children}
    </button>
  );
}

export function PanelToggle() {
  const open = usePlanner(
    (state) => state.decisions.filter((decision) => !answerLabel(decision, state.answers[decision.id])).length,
  );
  return (
    <span
      data-part='drawer-toggles'
      role='group'
      aria-label='Drawer'
      className='inline-flex flex-none rounded-md border border-line'
    >
      <Side side='chat' label='Chat' shortcut='1'>
        <MessagesSquare size={16} />
      </Side>
      <span className='w-px bg-line' />
      <Side side='decisions' label={open ? `Decisions · ${open} open` : 'Decisions'} shortcut='2'>
        <SquareCheck size={16} />
        {open > 0 && (
          <span
            data-part='decisions-open'
            className='absolute -top-1 -right-1 grid h-4 min-w-4 place-items-center rounded-full bg-surface-2 px-1 text-2xs font-bold text-muted tabular-nums ring-1 ring-line'
          >
            {open}
          </span>
        )}
      </Side>
    </span>
  );
}
