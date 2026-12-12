// The folded dock: a see-through handle on the pane's bottom edge, a grabber and nothing else, so text it lands on
// still reads through it. A click (or h) brings the composer back up; it springs up as it arrives.
import { useCallback } from 'react';
import { springUp } from '../../../ui/motion.ts';
import { toggleDock } from '../../actions.ts';

export function DockSheet() {
  // stable, so it runs when the handle mounts and not on every render
  const arrive = useCallback((element: HTMLButtonElement | null) => {
    if (element) springUp(element, element.offsetHeight + 4);
  }, []);
  return (
    <button
      ref={arrive}
      type='button'
      data-part='dock-sheet'
      aria-label='Show the composer'
      aria-expanded={false}
      className='dock-sheet pointer-events-auto self-center'
      onClick={toggleDock}
    >
      <span className='dock-sheet-grabber' aria-hidden />
    </button>
  );
}
