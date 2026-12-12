// The page's keyboard shortcuts (shared/keys.ts lists them): pressed on the page, or in the plan's
// frame and passed up by the SDK.
import { PAGE_KEYS, VOICE_KEY } from '../shared/keys.ts';
import {
  dismissPeek,
  foldPeek,
  cancelEdit,
  cancelPick,
  closeDrawer,
  focusMessage,
  toggleDock,
  resizeDrawer,
  sendNow,
  setCommenting,
  showKeys,
  stepChange,
  toggleDrawer,
} from './actions.ts';
import { getState } from './store.ts';
import { cancelVoice, stopVoice, toggleVoice } from './voice/actions.ts';

/** [ and ] move the drawer's edge this far */
const DRAWER_STEP = 40;

/** Does what a key does. `mod`: with ⌘ or Ctrl. */
export function runKey(key: string, mod: boolean): void {
  const state = getState();
  if (mod) {
    if (key === 'Enter') void sendNow();
    // not under a dialog: the take would go into a box behind it
    else if (key === VOICE_KEY && !state.confirm && !state.keysOpen && !state.clearInfo && !state.integrationsOpen)
      void toggleVoice();
    return;
  }
  if (key === 'Escape') {
    // a take is thrown away first; then what's being written lets go; then the agent's reply; then the drawer closes
    if (state.voice.phase !== 'idle') cancelVoice();
    else if (state.pick) cancelPick();
    else if (state.editing) cancelEdit();
    else if (state.unseenReplies > 0) foldPeek(dismissPeek);
    else if (state.settings.railOpen && !state.confirm && !state.keysOpen) closeDrawer();
    return;
  }
  // an open dialog takes its own keys
  if (state.confirm || state.keysOpen) return;
  if (key === '1') toggleDrawer('chat');
  else if (key === '2') toggleDrawer('decisions');
  else if (key === '[') resizeDrawer(-DRAWER_STEP);
  else if (key === ']') resizeDrawer(DRAWER_STEP);
  else if (key === 'c') setCommenting(!state.commenting);
  else if (key === 'n') stepChange(1);
  else if (key === 'N') stepChange(-1);
  else if (key === 'm') focusMessage();
  else if (key === 'h') toggleDock();
  else if (key === '?') showKeys(true);
}

const typingIn = (target: EventTarget | null): boolean =>
  target instanceof HTMLTextAreaElement ||
  target instanceof HTMLInputElement ||
  target instanceof HTMLSelectElement ||
  (target instanceof HTMLElement && target.isContentEditable);

export function onKeyDown(event: KeyboardEvent): void {
  const mod = event.metaKey || event.ctrlKey;
  if (mod && !event.altKey && !event.shiftKey && (event.key === 'Enter' || event.key === VOICE_KEY)) {
    event.preventDefault();
    return runKey(event.key, true);
  }
  if (mod || event.altKey || event.isComposing) return;
  if (document.querySelector('dialog[open]')) return; // Esc closes it natively
  // while a take is on, Enter stops it and Esc throws it away, from the box too (it's read-only then)
  const { phase } = getState().voice;
  if (phase !== 'idle' && (event.key === 'Enter' || event.key === 'Escape')) {
    event.preventDefault();
    if (event.key === 'Escape') cancelVoice();
    else void stopVoice();
    return;
  }
  const typing = typingIn(event.target);
  if (event.key === 'Escape') {
    // the comment boxes take their own Esc (Composer.tsx); in the message box it closes the agent's reply
    // (the cursor stays), and with none it lets go of the keys
    if (typing && (event.target as HTMLElement).getAttribute('name') === 'message') {
      if (getState().unseenReplies > 0) foldPeek(dismissPeek);
      else (event.target as HTMLElement).blur();
    } else if (!typing) {
      // as the other shortcuts: the button clicked last lets go, or Chromium rings it now (a menu's own Esc hands focus
      // back to its trigger, so focus inside a popover stays)
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && !focused.closest('[popover]')) focused.blur();
      runKey('Escape', false);
    }
    return;
  }
  if (typing || !PAGE_KEYS.includes(event.key)) return;
  event.preventDefault();
  // a shortcut acts on the page, not on what was clicked last (as lens)
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  runKey(event.key, false);
}
