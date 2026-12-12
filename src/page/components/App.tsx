import { usePlanner } from '../store.ts';
import { Banner } from './Banner.tsx';
import { ClearDialog } from './ClearDialog.tsx';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { Dock } from './Dock/index.tsx';
import { Drawer } from './Drawer/index.tsx';
import { IntegrationsDialog } from './IntegrationsDialog.tsx';
import { KeysDialog } from './KeysDialog.tsx';
import { PlanFrame } from './PlanFrame.tsx';
import { TopSkeleton } from './PlannerSkeleton.tsx';
import { Top } from './Top.tsx';

/**
 * The plan full width; over it, the banner (when the server has something to say), the dock at the
 * bottom and the drawer on the right, when it's open.
 */
export function App() {
  const drawerOpen = usePlanner((state) => state.settings.railOpen);
  const drawerWidth = usePlanner((state) => state.settings.railWidth);
  const hasPlan = usePlanner((state) => state.view !== null);
  // the first ask for the plans hasn't come back: the planner's shape, the name the URL gives
  const loaded = usePlanner((state) => state.loaded);
  return (
    <div className='flex h-dvh flex-col' aria-busy={!loaded || undefined}>
      {loaded ? <Top /> : <TopSkeleton name={new URLSearchParams(location.search).get('plan')} />}
      {/* clip: the drawer slides in from past the right edge, which mustn't scroll the page sideways */}
      <div className='relative flex min-h-0 flex-1 overflow-clip'>
        <main data-part='pane' className='grid min-w-0 flex-1 bg-surface'>
          <PlanFrame />
        </main>
        <Banner />
        {loaded && <Dock />}
        {loaded && hasPlan && drawerOpen && <Drawer width={drawerWidth} />}
      </div>
      <ConfirmDialog />
      <KeysDialog />
      <ClearDialog />
      <IntegrationsDialog />
    </div>
  );
}
