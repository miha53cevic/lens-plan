// The top bar, laid out as lens's viewer header: the name, then the drawer's pair, Comment and Build it
// on the right, ending in the theme and the ⋯ menu.
import {
  ArrowUpCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Ellipsis,
  Hammer,
  Keyboard,
  Minus,
  MousePointerClick,
  Plus,
  Power,
  Trash2,
  Plug,
} from 'lucide-react';
import { Brand } from '../../ui/Brand.tsx';
import { Roll } from '../../ui/Roll.tsx';
import { Button } from '../../ui/Button.tsx';
import { IconButton } from '../../ui/IconButton.tsx';
import { Menu, MenuItem, MenuSection, MenuSeparator, MenuSwitch } from '../../ui/Menu.tsx';
import { ThemeMenu, type ThemeOption } from '../../ui/ThemeMenu.tsx';
import { TopBar, TopBarDivider } from '../../ui/TopBar.tsx';
import { isClosed } from '../../shared/status.ts';
import { THEMES } from '../../shared/theme.ts';
import type { PlanSummary } from '../../shared/types.ts';
import { UI_ZOOMS } from '../../shared/settings.ts';
import {
  askConfirm,
  copyPlanPath,
  copyUpdateCommand,
  openClear,
  openPlan,
  pickTheme,
  setCommenting,
  setLiveMocks,
  setUpdateCheck,
  showKeys,
  stepChange,
  stepZoom,
} from '../actions.ts';
import { usePlanner } from '../store.ts';
import { openIntegrations } from '../voice/actions.ts';
import { PanelToggle } from './PanelToggle.tsx';

const THEME_OPTIONS: ThemeOption[] = THEMES.map(({ name, bg, accent }) => ({ name, bg, accent }));
const done = (plan: PlanSummary): boolean => isClosed(plan.status);

/** The open plan's name; its menu goes to the repository's other plans. */
function PlanMenu() {
  const plans = usePlanner((state) => state.plans);
  const name = usePlanner((state) => state.name);
  const item = (plan: PlanSummary) => (
    <MenuItem
      key={plan.name}
      id={'plan-' + plan.name}
      icon={<Check size={14} className={plan.name === name ? 'text-accent' : 'invisible'} />}
      onSelect={() => openPlan(plan.name)}
    >
      <span className='flex items-center justify-between gap-3'>
        <span className='truncate'>{plan.name}</span>
        <span className='text-xs text-faint'>{plan.status}</span>
      </span>
    </MenuItem>
  );
  const active = plans.filter((plan) => !done(plan));
  const finished = plans.filter(done);
  return (
    <Menu
      id='plan-menu'
      label='Plans in this repository'
      align='start'
      triggerClass='inline-flex w-auto max-w-[40vw] gap-1 rounded-md px-2 text-md font-semibold text-text'
      className='w-[320px]'
      trigger={
        <>
          <span className='truncate'>{name ?? 'No plan'}</span>
          <ChevronDown size={13} className='flex-none text-muted' />
        </>
      }
    >
      {active.length > 0 && <MenuSection title='Plans'>{active.map(item)}</MenuSection>}
      {finished.length > 0 && <MenuSection title='Done'>{finished.map(item)}</MenuSection>}
    </Menu>
  );
}

/** lens's UI size: the whole page zoomed, the plan too, in the browser's steps. The menu stays open. */
function ZoomRow() {
  const zoom = usePlanner((state) => state.settings.uiZoom);
  return (
    <div data-part='ui-zoom' className='flex items-center gap-1 px-2 py-1'>
      <span className='flex-1'>UI size</span>
      <IconButton
        size='sm'
        label='Smaller'
        data-part='zoom-out'
        disabled={zoom === UI_ZOOMS[0]}
        onClick={() => stepZoom(-1)}
      >
        <Minus size={13} />
      </IconButton>
      <button
        type='button'
        data-part='zoom-reset'
        aria-label='Back to 100%'
        className='w-11 text-center text-sm tabular-nums text-muted hover:text-text'
        onClick={() => stepZoom(0)}
      >
        {zoom}%
      </button>
      <IconButton
        size='sm'
        label='Bigger'
        data-part='zoom-in'
        disabled={zoom === UI_ZOOMS[UI_ZOOMS.length - 1]}
        onClick={() => stepZoom(1)}
      >
        <Plus size={13} />
      </IconButton>
    </div>
  );
}

function MoreMenu() {
  const liveMocks = usePlanner((state) => state.settings.liveMocks);
  const ended = usePlanner((state) => state.view?.state.status === 'ended');
  const hasPlan = usePlanner((state) => state.view !== null);
  const updateCheck = usePlanner((state) => state.settings.updateCheck);
  // turning checks off hides it at once; the server stops sending it with the next stamp
  const newRelease = usePlanner((state) => (state.settings.updateCheck ? state.newRelease : null));
  const trigger = (
    <span className='relative inline-flex'>
      <Ellipsis size={16} />
      {newRelease && <span id='update-dot' className='absolute -top-1 -right-1 size-2 rounded-full bg-accent' />}
    </span>
  );
  return (
    <Menu
      id='more-btn'
      label={newRelease ? `More · floorplan ${newRelease} is out` : 'More'}
      trigger={trigger}
      className='w-[260px]'
    >
      {newRelease && (
        <>
          <MenuItem
            id='update-release'
            icon={<ArrowUpCircle size={14} className='text-accent' />}
            onSelect={() => void copyUpdateCommand()}
          >
            <span className='flex flex-col'>
              <span>floorplan {newRelease} is out</span>
              <span className='text-xs text-muted'>Copy `floorplan update`</span>
            </span>
          </MenuItem>
          <MenuSeparator />
        </>
      )}
      <MenuItem id='copy-path' icon={<Copy size={14} />} disabled={!hasPlan} onSelect={() => void copyPlanPath()}>
        Copy plan path
      </MenuItem>
      <MenuItem id='show-keys' icon={<Keyboard size={14} />} shortcut='?' onSelect={() => showKeys(true)}>
        Keyboard shortcuts
      </MenuItem>
      <MenuItem id='integrations' icon={<Plug size={14} />} onSelect={openIntegrations}>
        Integrations…
      </MenuItem>
      <MenuSeparator />
      <ZoomRow />
      <MenuSwitch id='live-mocks' checked={liveMocks} onChange={setLiveMocks}>
        Live mocks
      </MenuSwitch>
      <MenuSwitch id='update-check' checked={updateCheck} onChange={setUpdateCheck}>
        Check for updates
      </MenuSwitch>
      <MenuSeparator />
      <MenuItem id='clear-data' danger icon={<Trash2 size={14} />} onSelect={() => void openClear()}>
        Clear saved data…
      </MenuItem>
      <MenuItem
        id='end-plan'
        danger
        disabled={!hasPlan || ended}
        icon={<Power size={14} />}
        onSelect={() => askConfirm('end')}
      >
        {ended ? 'Plan ended' : 'End plan…'}
      </MenuItem>
    </Menu>
  );
}

/** What changed since the previous revision: how many, and arrows that step through them in the plan. */
function Changes() {
  const changes = usePlanner((state) => state.changes);
  if (!changes || changes.count === 0) return null;
  const { count, at } = changes;
  return (
    <span data-part='changes' className='flex flex-none items-center gap-1'>
      <Button size='sm' data-part='changes-count' onClick={() => stepChange(0)}>
        <span className='dot [--dot:var(--risk)]' />
        {at < 0 ? (
          <span>
            <Roll value={count} /> changed
          </span>
        ) : (
          <span>
            <Roll value={at + 1} /> of <Roll value={count} /> changed
          </span>
        )}
      </Button>
      <IconButton label='Previous change' shortcut='⇧N' data-part='changes-prev' onClick={() => stepChange(-1)}>
        <ChevronUp size={16} />
      </IconButton>
      <IconButton label='Next change' shortcut='n' data-part='changes-next' onClick={() => stepChange(1)}>
        <ChevronDown size={16} />
      </IconButton>
    </span>
  );
}

export function Top() {
  const view = usePlanner((state) => state.view);
  const commenting = usePlanner((state) => state.commenting);
  const theme = usePlanner((state) => state.settings.theme);
  const busy = usePlanner((state) => state.busy);
  const open = view !== null && !isClosed(view.state.status);
  return (
    <TopBar>
      <Brand />
      <PlanMenu />
      {view && (
        <span data-part='revision' className='flex-none text-sm text-faint'>
          rev <Roll value={view.state.revision} />
        </span>
      )}
      <Changes />
      <span className='flex-1' />
      {view && <PanelToggle />}
      {/* a mode, so it says so in words; highlighted only while on, and not in the accent */}
      <Button
        size='sm'
        data-part='comment-toggle'
        aria-pressed={commenting}
        className='aria-pressed:border-selected-ring aria-pressed:bg-selected-bg aria-pressed:text-text'
        onClick={() => setCommenting(!commenting)}
      >
        <MousePointerClick size={14} /> Comment
      </Button>
      {/* the loop's last step, so the one button in the accent; it asks first (ConfirmDialog) */}
      {open && (
        <Button size='sm' variant='primary' data-part='build' disabled={busy} onClick={() => askConfirm('build')}>
          <Hammer size={13} /> Build it…
        </Button>
      )}
      <TopBarDivider />
      <ThemeMenu theme={theme} themes={THEME_OPTIONS} onPick={pickTheme} />
      <MoreMenu />
    </TopBar>
  );
}
