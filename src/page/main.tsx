// The planner page's entry point, bundled by the server when it starts (server.ts bundlePage).
import { createRoot } from 'react-dom/client';
// Tailwind's entry names the layers, so it comes first; then lens's tokens and base styles
import '../ui/styles/tailwind.css';
import '../ui/styles/tokens.css';
import '../ui/styles/base.css';
import { ErrorBoundary } from '../ui/ErrorBoundary.tsx';
import { motionReady } from '../ui/motion.ts';
import { installTooltips } from '../ui/tooltip.tsx';
import { applyZoom } from '../ui/zoom.ts';
import { DEFAULT_SETTINGS, parseSettings } from '../shared/settings.ts';
import { applyTheme } from '../shared/theme.ts';
import type { FromSdk } from '../shared/types.ts';
import {
  checkStamp,
  currentTheme,
  fromPlan,
  onFrameMessage,
  onVisible,
  pinsToSdk,
  setPageBuild,
  toSdk,
  watchStamp,
} from './actions.ts';
import { onKeyDown, runKey } from './keys.ts';
import { loadWhisper, refreshMics, voiceBusy } from './voice/actions.ts';
import { App } from './components/App.tsx';
import { getState, initialState, update, usePlanner } from './store.ts';
import { faviconHref, unseenFaviconHref } from '../shared/mark.ts';

function readData(): { settings?: unknown; build?: unknown; update?: unknown } {
  try {
    return JSON.parse(document.getElementById('planner-data')?.textContent || '{}') as {
      settings?: unknown;
      build?: unknown;
      update?: unknown;
    };
  } catch {
    return {};
  }
}

const data = readData();
update(initialState({ ...DEFAULT_SETTINGS, ...parseSettings(data.settings) }));
if (typeof data.build === 'string') setPageBuild(data.build);
if (typeof data.update === 'string') update({ newRelease: data.update });

// the theme is the document's, and the plan's: painted now, and again when the pick changes
const paint = () => {
  const theme = currentTheme();
  applyTheme(document.documentElement, theme);
  toSdk({ type: 'theme', theme });
};
paint();

// one tab is one plan: the title says which; the icon has a red badge while the agent said something not seen yet
const tab = () => {
  const { view, tabUnseen } = getState();
  document.title = view ? `${view.name} · floorplan` : 'floorplan';
  const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  const href = tabUnseen ? unseenFaviconHref : faviconHref;
  if (icon && icon.getAttribute('href') !== href) icon.setAttribute('href', href);
};
tab();

usePlanner.subscribe((state, previous) => {
  if (state.settings.theme !== previous.settings.theme) paint();
  // the server wrote the size on the page too, so this changes nothing at start
  if (state.settings.uiZoom !== previous.settings.uiZoom) applyZoom(document.documentElement, state.settings.uiZoom);
  if (state.view?.name !== previous.view?.name || state.tabUnseen !== previous.tabUnseen) tab();
  // the plan's pins: the queued comments, and the one open in the composer
  if (state.view?.state.queue !== previous.view?.state.queue || state.editing?.id !== previous.editing?.id) pinsToSdk();
});

window.addEventListener('message', (event: MessageEvent<FromSdk>) => {
  // a key pressed in the plan: the page's own, passed up by the SDK
  if (event.data?.type === 'key' && fromPlan(event)) return runKey(event.data.key, event.data.mod);
  void onFrameMessage(event);
});
document.addEventListener('keydown', onKeyDown);
document.addEventListener('visibilitychange', () => {
  onVisible();
  void checkStamp();
});
window.addEventListener('focus', onVisible);
// a take being recorded or transcribed isn't lost to a closed tab without asking
window.addEventListener('beforeunload', (event) => {
  if (voiceBusy(getState())) event.preventDefault();
});
navigator.mediaDevices?.addEventListener?.('devicechange', () => void refreshMics());
void watchStamp();
// the mic shows whether Whisper is set up; Integrations asks again whenever it opens
void loadWhisper();

const root = document.getElementById('root')!;
createRoot(root).render(
  <ErrorBoundary what='The planner'>
    <App />
  </ErrorBoundary>,
);
installTooltips();
motionReady();
