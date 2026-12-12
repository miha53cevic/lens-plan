// The planner's server: one per repository, on loopback. It serves the page, the plans (each with
// the SDK injected, in a frame that can't reach the API), and the API the page and `listen`/`reply`
// use (routes.ts). All state is on disk (store.ts), so a restart loses nothing but who's listening.
import { existsSync, readFileSync, statSync, watch } from 'node:fs';
import { extname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { PlanView } from '../shared/types.ts';
import { faviconHref } from '../shared/mark.ts';
import { bundles, isBinary, type Bundles } from './bundle.ts';
import { inside, PlannerError, planFile, plansDir, relPath } from './paths.ts';
import { api, decode, fail, json, type ApiServer } from './routes.ts';
import { isClosed } from '../shared/status.ts';
import {
  assetsStamp,
  clearTaken,
  ensurePlansDir,
  listPlans,
  readState,
  requirePlan,
  syncRevision,
  takeLiveMocks,
  takeOutbox,
} from './store.ts';
import { readSettings } from './settings.ts';
import { plannerCss } from './theme.ts';
import { record } from './timings.ts';
import { askGitHub, checkForUpdate, newerRelease } from './updateCheck.ts';
import { sweepTmp, transcribing } from './whisper.ts';
import pkg from '../../package.json' with { type: 'json' };

export const VERSION = 1;

/** How long one `listen` (or held stamp) request is held before it answers and is asked again. */
const HOLD_MS = 25_000;
/** An editor's save can be several file events (write, rename): they bump once. */
const WATCH_DEBOUNCE_MS = 10;
/** A bundler writes a plan's assets as several files (mock.js, then mock.css): one reload */
const ASSETS_DEBOUNCE_MS = 150;
/** A save in the page's sources is often several files (a formatter, a branch switch): one rebuild */
const SOURCE_DEBOUNCE_MS = 150;
/** The sources the page and the SDK are bundled from: rebuilt when they change, from a checkout */
const PAGE_SOURCES = ['page', 'ui', 'shared'].map((dir) => join(import.meta.dir, '..', dir));
/** A gap between two `listen` requests shorter than this still counts as listening. */
const LISTEN_GRACE_MS = 4_000;
/**
 * A gap between two held stamps from a page showing a plan shorter than this still counts as a tab
 * showing it; so do the first moments after the server starts, while open pages reconnect.
 */
const VIEW_GRACE_MS = 4_000;
/** How often a running server looks whether the day's update check is due */
const UPDATE_TICK_MS = 6 * 60 * 60_000;

// "</script" in the code would end the inline script early, "</style" the inline style; "<\/" means
// the same in strings, template literals and regexes alike
const inlineScript = (code: string): string => code.replace(/<\/script/gi, '<\\/script');
const inlineStyle = (css: string): string => css.replace(/<\/style/gi, '<\\/style');

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};

// what a plan may load: itself and its folder, inline script and style, and the CDNs and font
// hosts the guide names. It can't connect anywhere, and only the planner may frame it.
const CDNS = 'https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com';
function planCsp(origin: string): string {
  return [
    `default-src ${origin} data: blob:`,
    `script-src ${origin} 'unsafe-inline' ${CDNS}`,
    `style-src ${origin} 'unsafe-inline' https://fonts.googleapis.com ${CDNS}`,
    `font-src ${origin} data: https://fonts.gstatic.com ${CDNS}`,
    `img-src ${origin} data: blob: https:`,
    `connect-src 'none'`,
    `frame-ancestors ${origin}`,
    `form-action 'none'`,
    `base-uri 'none'`,
  ].join('; ');
}

const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "frame-src 'self'",
  "connect-src 'self'",
  // the page may be framed by another loopback page (lens's app, later), nothing else
  'frame-ancestors http://127.0.0.1:* http://localhost:*',
].join('; ');

function injectSdk(html: string, sdk: string): string {
  // the bundle is already safe to inline (inlineScript)
  const tag = `<script>${sdk}</script>`;
  const at = html.search(/<\/body\s*>/i);
  return at >= 0 ? `${html.slice(0, at)}${tag}${html.slice(at)}` : `${html}${tag}`;
}

export type PlannerServer = { port: number; url: string; stop: () => void };

export async function startServer(
  root: string,
  options: {
    port?: number;
    /** Tried first, any free port when it's taken: the repo's last port, so the browser's mic permission holds */
    preferPort?: number;
    idleMs?: number;
    viewGraceMs?: number;
    /** From a checkout, rebuild the page when its sources change (on unless false; tests turn it off) */
    watchSources?: boolean;
    /**
     * Asks for the latest release's version, for the daily update check (updateCheck.ts): GitHub
     * in the binary; from a checkout none, so nothing is checked or shown. Tests pass their own.
     */
    latestVersion?: (() => Promise<string>) | null;
    /** The version a newer release is compared with: this build's (tests set it) */
    version?: string;
    onStop?: () => void;
  } = {},
): Promise<PlannerServer> {
  const startedMs = performance.now();
  ensurePlansDir(root);
  // a run killed with its server left its clip behind
  sweepTmp();
  let pageBundle = { script: '', css: '' };
  let sdkJs = '';
  /** Names the bundle the page runs: a page that sees another in the stamp reloads */
  let build = '';
  const useBundles = (built: Bundles): void => {
    pageBundle = { script: inlineScript(built.pageScript), css: inlineStyle(built.pageCss) };
    sdkJs = inlineScript(built.sdk);
    build = Bun.hash(built.pageScript + built.pageCss + built.sdk).toString(36);
  };
  const bundleStart = performance.now();
  useBundles(await bundles());
  record(root, 'server', 'bundle', performance.now() - bundleStart, isBinary() ? 'prebuilt' : 'from source');

  const latestVersion = options.latestVersion === undefined ? (isBinary() ? askGitHub : null) : options.latestVersion;
  const appVersion = options.version ?? pkg.version;
  /** The newer release the page shows in its ⋯ menu; null when there's none, or checks are off */
  const availableUpdate = (): string | null =>
    latestVersion && readSettings().updateCheck ? newerRelease(appVersion) : null;

  // bumped on every change the page should notice; the plans' own files are in the stamp by mtime
  let version = 0;
  // pages holding `GET /api/stamp?since=`, answered on the next bump
  const stampWaiters = new Set<() => void>();
  const bump = (): void => {
    version++;
    for (const resolve of stampWaiters) resolve();
  };
  const waiters = new Map<string, Set<() => void>>();
  // for the timings: when a send went to a waiting `listen`, and a reply to a page that will ask for it
  const sentAt = new Map<string, number>();
  const repliedAt = new Map<string, number>();
  const lastListen = new Map<string, number>();
  // one listen per plan: the newest `floorplan listen` process's id, and the ids it took over from
  const currentListen = new Map<string, string>();
  const retired = new Map<string, Set<string>>();
  let lastRequest = Date.now();
  // pages holding a stamp, by the plan they show: a closed tab's request aborts, so it drops at once
  const viewers = new Map<string, number>();
  const lastViewed = new Map<string, number>();
  const startedAt = Date.now();
  const viewGraceMs = options.viewGraceMs ?? VIEW_GRACE_MS;
  const viewing = (name: string): boolean =>
    (viewers.get(name) ?? 0) > 0 || Date.now() - (lastViewed.get(name) ?? startedAt) < viewGraceMs;
  let stopping = false;

  const wake = (name: string): void => {
    for (const resolve of waiters.get(name) ?? []) resolve();
  };
  const listening = (name: string): boolean =>
    (waiters.get(name)?.size ?? 0) > 0 || Date.now() - (lastListen.get(name) ?? 0) < LISTEN_GRACE_MS;

  function stamp(): string {
    const plans = listPlans(root)
      // a plan's assets too: a rebuilt mock with the same HTML still reaches the page
      .map((plan) => `${plan.name}@${plan.modified}@${assetsStamp(root, plan.name)}`)
      .join('|');
    const listeners = [...waiters.entries()]
      .filter(([name]) => listening(name))
      .map(([name]) => name)
      .join(',');
    return `${version}:${Bun.hash(`${plans}#${listeners}`)}`;
  }

  function view(name: string): PlanView {
    requirePlan(root, name);
    const replied = repliedAt.get(name);
    repliedAt.delete(name);
    const answer: PlanView = {
      name,
      file: relPath(root, planFile(root, name)),
      state: syncRevision(root, name),
      listening: listening(name),
      assets: assetsStamp(root, name),
    };
    if (replied !== undefined) record(root, 'server', 'reply → page', performance.now() - replied, name);
    return answer;
  }

  /**
   * A `floorplan listen` process says who it is (`id`) and whether this is a re-ask after a hold (`again`). A new
   * one takes the plan over: the others are told so and exit. A re-ask never takes over (after a restart the server
   * can't tell old from new); an old CLI, with no id, neither takes over nor is taken over.
   */
  const superseded = (name: string, id: string | null): boolean => id !== null && Boolean(retired.get(name)?.has(id));
  function claimListen(name: string, id: string | null, again: boolean): void {
    if (id === null) return;
    const current = currentListen.get(name);
    if (current === id || (again && current !== undefined)) return;
    currentListen.set(name, id);
    if (current === undefined) return;
    const old = retired.get(name) ?? new Set<string>();
    old.add(current);
    // a few are plenty: an id is only ever re-asked with while its process lives
    if (old.size > 20) old.delete(old.values().next().value!);
    retired.set(name, old);
    wake(name);
  }

  async function listen(name: string, request: Request, id: string | null = null, again = false): Promise<Response> {
    requirePlan(root, name);
    if (superseded(name, id)) return json({ superseded: true });
    claimListen(name, id, again);
    // the agent is back: whatever it took, it isn't working on it any more (a re-ask is a listen that took nothing)
    if (!again && readState(root, name).outbox.length === 0) clearTaken(root, name);
    const was = listening(name);
    let handedOver = false;
    let resolveWait: () => void = () => {};
    const woken = new Promise<void>((resolve) => {
      resolveWait = resolve;
    });
    const set = waiters.get(name) ?? new Set();
    waiters.set(name, set.add(resolveWait));
    if (!was) bump();
    try {
      const before = readState(root, name);
      // a closed plan takes no sends: nothing to wait for (a build nobody collected is still handed over)
      if (before.outbox.length === 0 && isClosed(before.status)) return json({ closed: before.status });
      if (!stopping && before.outbox.length === 0) {
        const timer = setTimeout(resolveWait, HOLD_MS);
        request.signal.addEventListener('abort', resolveWait);
        await woken;
        clearTimeout(timer);
      }
      // a CLI that went away mustn't take the deliveries with it
      if (request.signal.aborted) return new Response(null, { status: 204 });
      if (stopping) return json({ stopped: true });
      if (superseded(name, id)) return json({ superseded: true });
      const deliveries = takeOutbox(root, name);
      handedOver = deliveries.length > 0;
      const sent = sentAt.get(name);
      if (handedOver && sent !== undefined) record(root, 'server', 'send → listen', performance.now() - sent, name);
      sentAt.delete(name);
      if (!handedOver) {
        // ended while it waited (`floorplan end`)
        const { status } = readState(root, name);
        return isClosed(status) ? json({ closed: status }) : new Response(null, { status: 204 });
      }
      // only a send: an end needs no more of the guide
      const liveMocks = deliveries.at(-1)!.kind === 'end' ? null : takeLiveMocks(root, name, readSettings().liveMocks);
      return json(liveMocks === null ? { deliveries } : { deliveries, liveMocks });
    } finally {
      set.delete(resolveWait);
      // a listen that timed out is asked again at once; one that handed a send over has ended: its agent is working
      if (handedOver) lastListen.delete(name);
      else {
        lastListen.set(name, Date.now());
        // no listen comes back within the grace: the agent stopped listening, which the page shows
        setTimeout(() => {
          if (!listening(name)) bump();
        }, LISTEN_GRACE_MS + 10).unref();
      }
      bump();
    }
  }

  /**
   * The stamp; with `since`, held until it differs from that (or HOLD_MS passes), so the page hears a
   * change as it happens instead of on its next poll.
   */
  async function heldStamp(since: string | null, plan: string | null, request: Request): Promise<Response> {
    if (plan) viewers.set(plan, (viewers.get(plan) ?? 0) + 1);
    try {
      return await holdStamp(since, request);
    } finally {
      if (plan) {
        const left = (viewers.get(plan) ?? 1) - 1;
        if (left > 0) viewers.set(plan, left);
        else viewers.delete(plan);
        lastViewed.set(plan, Date.now());
      }
    }
  }

  async function holdStamp(since: string | null, request: Request): Promise<Response> {
    if (since !== null && since === stamp() && !stopping) {
      let resolveWait: () => void = () => {};
      const woken = new Promise<void>((resolve) => {
        resolveWait = resolve;
      });
      stampWaiters.add(resolveWait);
      const timer = setTimeout(resolveWait, HOLD_MS);
      request.signal.addEventListener('abort', resolveWait);
      try {
        await woken;
      } finally {
        clearTimeout(timer);
        stampWaiters.delete(resolveWait);
      }
    }
    return json({ stamp: stamp(), build, update: availableUpdate() });
  }

  // what the routes (routes.ts) need from the running server
  const apiServer: ApiServer = {
    root,
    bump,
    heldStamp,
    listen,
    listening,
    view,
    sent(name) {
      // timed only when an agent waits for it: otherwise it's the agent's absence that's measured
      if ((waiters.get(name)?.size ?? 0) > 0) sentAt.set(name, performance.now());
      bump();
      wake(name);
    },
    replied(name, willListen) {
      const seen = viewing(name);
      if (seen) repliedAt.set(name, performance.now());
      // `reply --listen`: its listen is on the way, so the page goes from working to listening, not via no agent
      if (seen && willListen) {
        lastListen.set(name, Date.now());
        setTimeout(() => {
          if (!listening(name)) bump();
        }, LISTEN_GRACE_MS + 10).unref();
      }
      bump();
      return seen;
    },
    ended(name) {
      bump();
      wake(name);
    },
    stop() {
      const told = [...waiters.values()].reduce((count, set) => count + set.size, 0);
      setTimeout(() => stop(), 50);
      return told;
    },
  };

  function serveFile(rest: string, origin: string): Response {
    const dir = plansDir(root);
    // only what a plan may use: plans, their <name>.assets/ folders, and planner.css. Never the server's
    // file or log, the .gitignore, or a plan's state folder (answers, snapshots)
    const path = decode(rest);
    const [top = '', ...under] = path.split('/');
    const allowed = under.length ? top.endsWith('.assets') : top.endsWith('.html') || top === 'planner.css';
    if (!allowed) return fail('not found', 404);
    // an asset stays inside its own <name>.assets/: `..` can't climb out to a state folder beside it
    const file = under.length ? inside(join(dir, top), under.join('/')) : inside(dir, top);
    if (!file || !existsSync(file) || !statSync(file).isFile()) {
      if (path === 'planner.css') return new Response(plannerCss, { headers: { 'content-type': TYPES['.css']! } });
      return fail('not found', 404);
    }
    const type = TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
    const headers: Record<string, string> = {
      'content-type': type,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    };
    if (type.startsWith('text/html')) {
      headers['content-security-policy'] = planCsp(origin);
      return new Response(injectSdk(readFileSync(file, 'utf8'), sdkJs), { headers });
    }
    return new Response(Bun.file(file), { headers });
  }

  // the settings go in with the page, so it opens in its theme, at its size and with its panels as they were
  const page = (): string => {
    const settings = readSettings();
    // as lens: the page arrives zoomed, and main.tsx keeps it so
    const zoom =
      settings.uiZoom === 100 ? '' : ` style="zoom:${settings.uiZoom / 100};--ui-zoom:${settings.uiZoom / 100}"`;
    return `<!doctype html>
<html lang="en"${zoom}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>floorplan</title>
<link rel="icon" href="${faviconHref}">
<style>${pageBundle.css}</style>
<script id="planner-data" type="application/json">${JSON.stringify({ settings, build, update: availableUpdate() }).replace(/</g, '\\u003c')}</script>
</head>
<body>
<div id="root"></div>
<script>${pageBundle.script}</script>
</body>
</html>`;
  };

  const serveOn = (port: number): Bun.Server<undefined> =>
    Bun.serve({
      hostname: '127.0.0.1',
      port,
      // a listen is held for HOLD_MS; the socket must outlive it
      idleTimeout: Math.ceil(HOLD_MS / 1000) + 15,
      async fetch(request): Promise<Response> {
        const url = new URL(request.url);
        // `floorplan ps` asking how idle it is isn't using it
        if (url.pathname !== '/health') lastRequest = Date.now();
        // DNS rebinding: answer only to the loopback names
        const host = request.headers.get('host') ?? '';
        if (host !== `127.0.0.1:${server.port}` && host !== `localhost:${server.port}`) {
          return fail('forbidden host', 403);
        }
        const origin: string = `http://${host}`;
        try {
          if (url.pathname.startsWith('/api/')) {
            // every change carries this header: a plan's frame (opaque origin) can't send it
            // without a CORS preflight, which is never answered
            if (request.method !== 'GET' && request.headers.get('x-planner') !== '1') return fail('forbidden', 403);
            return await api(apiServer, request, url);
          }
          if (url.pathname === '/health') {
            return json({ ok: true, root, version: VERSION, pid: process.pid, idleMs: Date.now() - lastRequest });
          }
          if (url.pathname.startsWith('/plan/')) return serveFile(url.pathname.slice('/plan/'.length), origin);
          if (url.pathname === '/') {
            return new Response(page(), {
              headers: {
                'content-type': TYPES['.html']!,
                'content-security-policy': PAGE_CSP,
                'cache-control': 'no-store',
              },
            });
          }
          return fail('not found', 404);
        } catch (error) {
          if (error instanceof PlannerError) return fail(error.message);
          console.error(error);
          return fail(error instanceof Error ? error.message : String(error), 500);
        }
      },
    });
  // a port asked for is the caller's; a preferred one (the repo's last, ports.ts) gives way when it's taken
  let server: Bun.Server<undefined>;
  try {
    server = serveOn(options.port ?? options.preferPort ?? 0);
  } catch (error) {
    if (options.port !== undefined || !options.preferPort) throw error;
    server = serveOn(0);
  }

  // an agent's edit to a plan (or a new plan), or to a plan's assets, reaches held stamps at once; the stamp
  // sees it by mtime. Nothing else in .floorplan/ (state folders, the server's own files) bumps
  let watchTimer: ReturnType<typeof setTimeout> | undefined;
  const watcher = watch(plansDir(root), { recursive: true }, (_event, file) => {
    if (!file) return;
    const [top = '', ...under] = file.split(/[\\/]/);
    const wait =
      under.length === 0 && top.endsWith('.html')
        ? WATCH_DEBOUNCE_MS
        : under.length && top.endsWith('.assets')
          ? ASSETS_DEBOUNCE_MS
          : null;
    if (wait === null) return;
    clearTimeout(watchTimer);
    watchTimer = setTimeout(bump, wait);
  });

  // from a checkout, the page's own sources: a change rebuilds it, and open pages reload (the stamp's
  // build). The server's code (src/cli) needs a restart; `floorplan ps` says when.
  let sourceTimer: ReturnType<typeof setTimeout> | undefined;
  const rebuild = async (changed: string): Promise<void> => {
    const start = performance.now();
    try {
      useBundles(await bundles());
      record(root, 'server', 'rebundle', performance.now() - start, changed);
      bump();
    } catch (error) {
      // a file saved half-way: the page keeps the last bundle that built
      console.error(`floorplan: the page didn't rebuild after ${changed} changed:`, error);
    }
  };
  const sourceWatchers =
    isBinary() || options.watchSources === false
      ? []
      : PAGE_SOURCES.filter((dir) => existsSync(dir)).map((dir) =>
          watch(dir, { recursive: true }, (_event, file) => {
            if (!file || !/\.(tsx?|css)$/.test(file)) return;
            clearTimeout(sourceTimer);
            sourceTimer = setTimeout(() => void rebuild(file), SOURCE_DEBOUNCE_MS);
          }),
        );

  // the daily update check: at start and every few hours while running; update.json says whether a
  // day has passed, so most ticks read one small file and stop
  const checkUpdate = async (): Promise<void> => {
    if (!latestVersion || stopping || !readSettings().updateCheck) return;
    const start = performance.now();
    const result = await checkForUpdate(latestVersion).catch(() => 'failed' as const);
    if (result !== 'skipped') record(root, 'server', 'update check', performance.now() - start, result);
    if (result === 'changed') bump();
  };
  void checkUpdate();
  const updateTimer = latestVersion ? setInterval(() => void checkUpdate(), UPDATE_TICK_MS) : null;

  const idleMs = options.idleMs;
  const idleTimer = idleMs
    ? setInterval(() => {
        const someoneWaits = [...waiters.values()].some((set) => set.size > 0);
        // a transcription in flight is the reader waiting too
        if (!someoneWaits && !transcribing() && Date.now() - lastRequest > idleMs) stop();
      }, 30_000)
    : null;

  /**
   * Agents waiting in `listen` are told it stopped, so they don't start it again; their answers get a
   * moment to go out before the sockets close.
   */
  function stop(): void {
    if (stopping) return;
    stopping = true;
    if (idleTimer) clearInterval(idleTimer);
    if (updateTimer) clearInterval(updateTimer);
    watcher.close();
    clearTimeout(watchTimer);
    for (const sourceWatcher of sourceWatchers) sourceWatcher.close();
    clearTimeout(sourceTimer);
    for (const resolve of stampWaiters) resolve();
    const anyone = waiters.size > 0;
    for (const name of waiters.keys()) wake(name);
    setTimeout(
      () => {
        server.stop(true);
        options.onStop?.();
      },
      anyone ? 300 : 0,
    );
  }

  const port = server.port ?? 0;
  record(root, 'server', 'start', performance.now() - startedMs);
  return { port, url: `http://127.0.0.1:${port}`, stop };
}
