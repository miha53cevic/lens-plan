// Page tests: a real planner server in its own process (happy-dom replaces fetch and Response in
// this one), and the page's real bundle run in happy-dom against it. The plan's frame isn't loaded:
// happy-dom gives a frame another parent window, so the tests play the SDK's side, sending the
// messages it would. Each test file gets one page; its tests run in order on it.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { fireEvent } from '@testing-library/dom';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readState } from '../../src/cli/store.ts';
import type { FromSdk, PlanState } from '../../src/shared/types.ts';
import { tempRoot } from '../helpers.ts';

const CLI = join(import.meta.dir, '..', '..', 'src', 'cli', 'cli.ts');

export type Planner = { root: string; url: string; home: string; process: ChildProcess };

/** A server for a fresh root with `sample` in it; more plans are the test's to add. */
export async function startPlanner(): Promise<Planner> {
  const root = tempRoot();
  const home = join(root, '.home');
  mkdirSync(home, { recursive: true });
  const child = spawn(process.execPath, [CLI, 'serve', '--root', root], {
    cwd: root,
    env: { ...process.env, FLOORPLAN_HOME: home },
    stdio: 'ignore',
  });
  const info = join(root, '.floorplan', 'server.json');
  for (let tries = 0; tries < 200 && !existsSync(info); tries++) await Bun.sleep(25);
  const { port } = JSON.parse(readFileSync(info, 'utf8')) as { port: number };
  return { root, url: `http://127.0.0.1:${port}`, home, process: child };
}

/**
 * What happy-dom reports on the console that these tests expect, kept out of the run's output so a
 * real error isn't lost among them: the plan's frame not loading (frames don't load here, see
 * above); a hang-up on a request the page aborted (switching plans aborts the held stamp); and, once
 * stopPlanner kills the server, the held stamp failing (for the rest of the file: it can come after
 * the teardown). Anything else still prints.
 */
let stopping = false;
const consoleError = console.error;
function expectedError(value: unknown): boolean {
  const error = value as { name?: string; message?: string; code?: string } | null;
  if (error?.name === 'NotSupportedError' && error.message?.includes('Iframe page loading is disabled')) return true;
  if (error?.code === 'ECONNRESET' && error.message === 'socket hang up') return true;
  return stopping && ['ECONNREFUSED', 'ECONNRESET', 'EPIPE'].includes(error?.code ?? '');
}
console.error = (...args: unknown[]) => {
  if (!expectedError(args[0])) consoleError(...args);
};

export async function stopPlanner(planner: Planner): Promise<void> {
  // the page holds a stamp request open: let it fail with the server, not be aborted by the teardown
  stopping = true;
  const exited = new Promise((resolve) => planner.process.once('exit', resolve));
  planner.process.kill();
  await exited;
  await Bun.sleep(50);
  await GlobalRegistrator.unregister();
}

/** Opens the page as the browser would: its HTML's inline style and script, in happy-dom. */
export async function openPage(planner: Planner, query = ''): Promise<void> {
  const html = await (await fetch(`${planner.url}/${query}`)).text();
  const script = html.match(/<script>([\s\S]*?)<\/script>\s*<\/body>/)?.[1];
  if (!script) throw new Error('the page has no script');
  const root = html.match(/<html([^>]*)>/)?.[1] ?? '';
  GlobalRegistrator.register({ url: `${planner.url}/${query}`, width: 1400, height: 900 });
  // the page's own first paint: the theme on <html>, as the server wrote it
  for (const [, name, value] of root.matchAll(/\s([\w-]+)="([^"]*)"/g)) {
    document.documentElement.setAttribute(name!, value!.replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
  }
  // the server's favicon, which the page swaps while a reply is unseen
  const icon = html.match(/<link rel="icon" href="([^"]*)">/)?.[1];
  if (icon) {
    const link = document.createElement('link');
    link.rel = 'icon';
    link.href = icon;
    document.head.append(link);
  }
  const data = html.match(/<script id="planner-data" type="application\/json">([\s\S]*?)<\/script>/)?.[1];
  if (data) {
    const element = document.createElement('script');
    element.id = 'planner-data';
    element.type = 'application/json';
    element.textContent = data;
    document.head.append(element);
  }
  // the page mounts into the server's #root
  document.body.innerHTML = html.match(/<body>([\s\S]*?)<script>/)?.[1] ?? '';
  new Function(script)();
  await until(() => document.querySelector('[data-part=frame], [data-part=empty]'));
}

/** Waits for the page to get somewhere: real requests to a real server take real time. */
export async function until<T>(check: () => T, what = 'the page to update', ms = 4000): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

export const $ = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector);
export const $$ = (selector: string): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(selector)];
export const text = (selector: string): string => $(selector)?.textContent?.trim() ?? '';

export function must(selector: string): HTMLElement {
  const element = $(selector);
  if (!element) throw new Error(`nothing matches ${selector}`);
  return element;
}

export async function click(selector: string | Element): Promise<void> {
  fireEvent.click(typeof selector === 'string' ? must(selector) : selector);
  await tick();
}

export async function type(selector: string, value: string): Promise<void> {
  fireEvent.input(must(selector), { target: { value } });
  await tick();
}

export async function key(selector: string, name: string, options: KeyboardEventInit = {}): Promise<void> {
  fireEvent.keyDown(must(selector), { key: name, ...options });
  await tick();
}

export async function tick(): Promise<void> {
  for (let round = 0; round < 3; round++) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** A message from the plan's SDK, as it arrives from the frame. */
export async function fromSdk(message: FromSdk): Promise<void> {
  const frame = must('[data-part=frame]') as HTMLIFrameElement;
  window.dispatchEvent(new MessageEvent('message', { data: message, source: frame.contentWindow }));
  await tick();
}

export const state = (planner: Planner, name = 'sample'): PlanState => readState(planner.root, name);
