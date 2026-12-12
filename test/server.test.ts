import { afterEach, describe, expect, test } from 'bun:test';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startServer, type PlannerServer } from '../src/cli/server.ts';
import type { ClearKindInfo, Delivery, PlanSummary, PlanView } from '../src/shared/types.ts';
import { tempRoot } from './helpers.ts';
import { readUpdate, saveUpdate } from '../src/cli/updateCheck.ts';
import { saveSettings } from '../src/cli/settings.ts';

// the settings file goes to a temp folder, never the real ~/.floorplan
process.env.FLOORPLAN_HOME = join(tempRoot(), '.home');

let running: PlannerServer[] = [];
afterEach(() => {
  for (const server of running) server.stop();
  running = [];
});

async function serve(options: Parameters<typeof startServer>[1] = {}): Promise<{ root: string; url: string }> {
  const root = tempRoot();
  const server = await startServer(root, options);
  running.push(server);
  return { root, url: server.url };
}

const change = (url: string, method: string, body?: unknown): Promise<Response> =>
  fetch(url, {
    method,
    headers: { 'x-planner': '1', 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const plan = (url: string): string => `${url}/api/plans/sample`;

describe('serving', () => {
  test('the page, and a plan with the SDK injected under a CSP that only the planner may frame', async () => {
    const { url } = await serve();
    const page = await fetch(`${url}/`);
    expect(page.status).toBe(200);
    const pageHtml = await page.text();
    expect(pageHtml).toContain('<title>floorplan</title>');
    expect(pageHtml).toContain('<link rel="icon" href="data:image/svg+xml,');

    const served = await fetch(`${url}/plan/sample.html`);
    const html = await served.text();
    const csp = served.headers.get('content-security-policy') ?? '';
    expect(html).toContain('data-decision="storage"');
    expect(html.indexOf('__lp')).toBeGreaterThan(html.indexOf('</main>'));
    expect(csp).toContain(`frame-ancestors ${url}`);
    expect(csp).toContain("connect-src 'none'");
  });

  test('the injected SDK and the page script run as classic scripts', async () => {
    const { url } = await serve();
    const scripts = [await (await fetch(`${url}/plan/sample.html`)).text(), await (await fetch(`${url}/`)).text()].map(
      (html) => html.match(/<script>([\s\S]*)<\/script>/)![1]!,
    );
    // a parse error here is a page or plan that silently does nothing in the browser
    for (const code of scripts) expect(() => new Function(code)).not.toThrow();
  });

  test('planner.css is there for every plan, and a plan’s own file beside it wins', async () => {
    const { root, url } = await serve();
    const css = await (await fetch(`${url}/plan/planner.css`)).text();
    expect(css).toContain('--surface');
    expect(css).toContain('prefers-color-scheme: light');
    // a plan that takes the window
    expect(css).toContain('main.full');
    writeFileSync(join(root, '.floorplan/planner.css'), 'body{}');
    expect(await (await fetch(`${url}/plan/planner.css`)).text()).toBe('body{}');
  });

  test('nothing outside the plans folder, and not a plan’s state', async () => {
    const { url } = await serve();
    await fetch(`${plan(url)}`);
    for (const path of [
      '/plan/..%2fplanner-server.json',
      '/plan/%2e%2e/%2e%2e/etc/passwd',
      '/plan/sample/state.json',
      '/plan/server.json',
      '/plan/server.log',
      '/plan/.gitignore',
      '/plan/sample.assets/../sample/state.json',
      '/plan/sample.assets/..%2fsample/state.json',
      '/plan/sample.assets/%2e%2e/server.json',
    ]) {
      expect((await fetch(`${url}${path}`)).status).toBe(404);
    }
  });

  test('a plan’s <name>.assets/ folder is served', async () => {
    const { root, url } = await serve();
    mkdirSync(join(root, '.floorplan', 'sample.assets'));
    writeFileSync(join(root, '.floorplan', 'sample.assets', 'a.css'), 'main{}');
    expect(await (await fetch(`${url}/plan/sample.assets/a.css`)).text()).toBe('main{}');
  });

  test('another Host is refused (DNS rebinding)', async () => {
    const { url } = await serve();
    const response = await fetch(`${url}/api/plans`, { headers: { host: 'evil.example' } });
    expect(response.status).toBe(403);
  });

  test('a change without the planner header is refused', async () => {
    const { url } = await serve();
    const response = await fetch(`${plan(url)}/send`, { method: 'POST', body: '{"kind":"build"}' });
    expect(response.status).toBe(403);
  });
});

describe('the API', () => {
  test('a view syncs the revision; an edited file is the next one', async () => {
    const { root, url } = await serve();
    expect(((await (await fetch(plan(url))).json()) as PlanView).state.revision).toBe(1);
    appendFileSync(join(root, '.floorplan/sample.html'), '<!-- 2 -->');
    expect(((await (await fetch(plan(url))).json()) as PlanView).state.revision).toBe(2);
    expect(await (await fetch(`${plan(url)}/revisions/1`)).text()).not.toContain('<!-- 2 -->');
  });

  test('the stamp changes when something does', async () => {
    const { url } = await serve();
    const stamp = async (): Promise<string> =>
      ((await (await fetch(`${url}/api/stamp`)).json()) as { stamp: string }).stamp;
    const before = await stamp();
    expect(await stamp()).toBe(before);
    await change(`${plan(url)}/comments`, 'POST', {
      target: { selector: null, label: 'Plan', quote: null },
      text: 'x',
    });
    expect(await stamp()).not.toBe(before);
  });

  test('a held stamp answers at once when it already differs, else on the next change', async () => {
    const { url } = await serve();
    const stamp = async (since?: string): Promise<string> =>
      ((await (await fetch(`${url}/api/stamp${since ? `?since=${since}` : ''}`)).json()) as { stamp: string }).stamp;
    const before = await stamp();
    expect(await stamp('old')).toBe(before);

    let answered = false;
    const held = stamp(before).then((next) => {
      answered = true;
      return next;
    });
    await Bun.sleep(100);
    expect(answered).toBe(false);
    await change(`${plan(url)}/comments`, 'POST', {
      target: { selector: null, label: 'Plan', quote: null },
      text: 'x',
    });
    expect(await held).not.toBe(before);
  });

  test("a held stamp answers when a plan's file is edited", async () => {
    const { root, url } = await serve();
    const before = ((await (await fetch(`${url}/api/stamp`)).json()) as { stamp: string }).stamp;
    const held = fetch(`${url}/api/stamp?since=${before}`).then(
      async (r) => ((await r.json()) as { stamp: string }).stamp,
    );
    await Bun.sleep(100);
    appendFileSync(join(root, '.floorplan/sample.html'), '<!-- edited -->');
    const next = await Promise.race([held, Bun.sleep(1000).then(() => 'timed out')]);
    expect(next).not.toBe('timed out');
    expect(next).not.toBe(before);
  });

  test("a change to a plan's assets wakes held stamps and moves its view's assets, with no new revision", async () => {
    const { root, url } = await serve();
    mkdirSync(join(root, '.floorplan', 'other.assets'), { recursive: true });
    const view = async (): Promise<PlanView> => (await (await fetch(plan(url))).json()) as PlanView;
    const first = await view();
    expect(first.assets).toBe(0);
    const before = ((await (await fetch(`${url}/api/stamp`)).json()) as { stamp: string }).stamp;
    const held = fetch(`${url}/api/stamp?since=${before}`).then(
      async (r) => ((await r.json()) as { stamp: string }).stamp,
    );
    await Bun.sleep(100);
    mkdirSync(join(root, '.floorplan', 'sample.assets'), { recursive: true });
    writeFileSync(join(root, '.floorplan', 'sample.assets', 'mock.js'), 'mock');
    const next = await Promise.race([held, Bun.sleep(2000).then(() => 'timed out')]);
    expect(next).not.toBe('timed out');
    expect(next).not.toBe(before);
    const after = await view();
    expect(after.assets).toBeGreaterThan(0);
    expect(after.state.revision).toBe(first.state.revision);

    // another plan's assets leave this plan's as they were
    writeFileSync(join(root, '.floorplan', 'other.assets', 'mock.js'), 'other');
    expect((await view()).assets).toBe(after.assets);
  });

  test("a file in a plan's state folder wakes no held stamp", async () => {
    const { root, url } = await serve();
    await fetch(plan(url));
    const before = ((await (await fetch(`${url}/api/stamp`)).json()) as { stamp: string }).stamp;
    let answered = false;
    void fetch(`${url}/api/stamp?since=${before}`).then(() => (answered = true));
    await Bun.sleep(100);
    writeFileSync(join(root, '.floorplan', 'sample', 'scratch.txt'), 'x');
    await Bun.sleep(400);
    expect(answered).toBe(false);
  });

  test('listen waits for a send, hands it over once, and shows as listening meanwhile', async () => {
    const { url } = await serve();
    const listening = fetch(`${plan(url)}/listen`);
    await Bun.sleep(100);
    expect(((await (await fetch(plan(url))).json()) as PlanView).listening).toBe(true);
    await change(`${plan(url)}/answers`, 'POST', {
      decisions: [{ id: 'storage', title: 'Where?', kind: 'choice', options: [{ value: 'docs', label: 'docs/' }] }],
      answers: { storage: 'docs', unknown: 'dropped' },
    });
    await change(`${plan(url)}/send`, 'POST', { kind: 'build', message: '' });
    const response = await listening;
    const { deliveries } = (await response.json()) as { deliveries: Delivery[] };
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({ kind: 'build', answers: { storage: 'docs' } });
  });

  test('stopping tells a waiting listen so, and lists it as listening until then', async () => {
    const root = tempRoot();
    const server = await startServer(root);
    const held = fetch(`${server.url}/api/plans/sample/listen`);
    await Bun.sleep(100);
    const listed = (await (await fetch(`${server.url}/api/plans`)).json()) as PlanSummary[];
    expect(listed[0]).toMatchObject({ name: 'sample', listening: true });
    const stop = (await (await change(`${server.url}/api/stop`, 'POST')).json()) as { told: number };
    expect(stop.told).toBe(1);
    expect(await (await held).json()).toEqual({ stopped: true });
  });

  test('a queued comment can be edited over the API', async () => {
    const { url } = await serve();
    const added = (await (
      await change(`${plan(url)}/comments`, 'POST', {
        target: { selector: null, label: 'Plan', quote: null },
        text: 'a',
      })
    ).json()) as { id: string };
    expect((await change(`${plan(url)}/comments/${added.id}`, 'PATCH', { text: 'b' })).status).toBe(200);
    const view = (await (await fetch(plan(url))).json()) as PlanView;
    expect(view.state.queue[0]!.text).toBe('b');
  });

  test('Live mocks flipped after open reaches the next send once, never an end', async () => {
    const { url } = await serve();
    const take = async () => (await (await fetch(`${plan(url)}/listen`)).json()) as { liveMocks?: boolean };
    await change(`${plan(url)}/status`, 'POST', { status: 'open' });
    await change(`${plan(url)}/send`, 'POST', { kind: 'feedback', message: 'a' });
    expect((await take()).liveMocks).toBeUndefined();
    await change(`${url}/api/settings`, 'POST', { liveMocks: true });
    try {
      await change(`${plan(url)}/send`, 'POST', { kind: 'feedback', message: 'b' });
      expect((await take()).liveMocks).toBe(true);
      await change(`${plan(url)}/send`, 'POST', { kind: 'feedback', message: 'c' });
      expect((await take()).liveMocks).toBeUndefined();
      await change(`${url}/api/settings`, 'POST', { liveMocks: false });
      await change(`${plan(url)}/send`, 'POST', { kind: 'end', message: '' });
      expect((await take()).liveMocks).toBeUndefined();
    } finally {
      await change(`${url}/api/settings`, 'POST', { liveMocks: false });
    }
  });

  test('a send nobody listened for waits on disk for the next listen', async () => {
    const { url } = await serve();
    await change(`${plan(url)}/send`, 'POST', { kind: 'end', message: '' });
    const response = await fetch(`${plan(url)}/listen`);
    expect(((await response.json()) as { deliveries: Delivery[] }).deliveries[0]?.kind).toBe('end');
  });

  test('a new listen clears a send left taken: an agent that went away after it shows as none, not working', async () => {
    const { url } = await serve();
    await change(`${plan(url)}/send`, 'POST', { kind: 'feedback', message: 'a' });
    await fetch(`${plan(url)}/listen`);
    expect(((await (await fetch(plan(url))).json()) as PlanView).state.taken).not.toBeNull();
    const ended = new AbortController();
    const again = fetch(`${plan(url)}/listen?id=b`, { signal: ended.signal }).catch(() => null);
    await Bun.sleep(100);
    ended.abort();
    await again;
    expect(((await (await fetch(plan(url))).json()) as PlanView).state.taken).toBeNull();
  });

  test('a listen on a closed plan answers at once; one waiting hears floorplan end', async () => {
    const { url } = await serve();
    await change(`${plan(url)}/status`, 'POST', { status: 'open' });
    const waiting = fetch(`${plan(url)}/listen?id=a`);
    await Bun.sleep(100);
    await change(`${plan(url)}/status`, 'POST', { status: 'ended' });
    expect(await (await waiting).json()).toEqual({ closed: 'ended' });
    expect(await (await fetch(`${plan(url)}/listen?id=b`)).json()).toEqual({ closed: 'ended' });
  });

  test('a build sent before anyone listened is still handed over on the built plan', async () => {
    const { url } = await serve();
    await change(`${plan(url)}/send`, 'POST', { kind: 'build', message: '' });
    const { deliveries } = (await (await fetch(`${plan(url)}/listen`)).json()) as { deliveries: Delivery[] };
    expect(deliveries[0]?.kind).toBe('build');
  });

  test('reopening a plan with an uncollected Build it says it dropped it', async () => {
    const { url } = await serve();
    await change(`${plan(url)}/send`, 'POST', { kind: 'build', message: '' });
    const opened = await (await change(`${plan(url)}/status`, 'POST', { status: 'open' })).json();
    expect(opened).toEqual({ ok: true, droppedBuild: true });
  });

  test('a new listen takes the plan over: the older is told, and its re-ask too', async () => {
    const { url } = await serve();
    const older = fetch(`${plan(url)}/listen?id=a`);
    await Bun.sleep(50);
    const newer = fetch(`${plan(url)}/listen?id=b`);
    expect(await (await older).json()).toEqual({ superseded: true });
    expect(await (await fetch(`${plan(url)}/listen?id=a&again=1`)).json()).toEqual({ superseded: true });
    await change(`${plan(url)}/send`, 'POST', { kind: 'feedback', message: 'x' });
    expect(((await (await newer).json()) as { deliveries: Delivery[] }).deliveries).toHaveLength(1);
    // nobody else waits: the page shows the agent working, not listening
    expect(((await (await fetch(plan(url))).json()) as PlanView).listening).toBe(false);
  });

  test('a re-ask never takes over: after a restart two listens can share the plan', async () => {
    const { url } = await serve();
    const one = fetch(`${plan(url)}/listen?id=a&again=1`);
    const two = fetch(`${plan(url)}/listen?id=b&again=1`);
    await Bun.sleep(100);
    await change(`${plan(url)}/send`, 'POST', { kind: 'feedback', message: 'x' });
    const statuses = (await Promise.all([one, two])).map((response) => response.status).sort();
    expect(statuses).toEqual([200, 204]);
  });

  test('reply --listen counts as listening until its listen arrives', async () => {
    const { url } = await serve();
    await change(`${plan(url)}/send`, 'POST', { kind: 'feedback', message: 'a' });
    await fetch(`${plan(url)}/listen`);
    await change(`${plan(url)}/send`, 'POST', { kind: 'feedback', message: 'b' });
    // a tab shows the plan: the grace after start
    const replied = await (await change(`${plan(url)}/reply`, 'POST', { text: 'Done.', listen: true })).json();
    expect(replied).toMatchObject({ viewing: true });
    expect(((await (await fetch(plan(url))).json()) as PlanView).listening).toBe(true);
  });

  test('settings: only valid fields are kept, widths clamped, and the page is served with them', async () => {
    const { url } = await serve();
    const response = await change(`${url}/api/settings`, 'POST', {
      theme: 'system',
      navWidth: 300,
      railWidth: 10,
      railOpen: false,
      uiZoom: 133,
    });
    expect(await response.json()).toEqual({
      theme: 'andromeda-italic',
      railOpen: false,
      railWidth: 280,
      uiZoom: 100,
      timings: true,
      liveMocks: false,
      updateCheck: true,
      dockFolded: false,
      voiceWords: [],
      voiceRules: [],
      whisperModel: null,
    });
    expect((await fetch(`${url}/api/settings`, { method: 'POST', body: '{}' })).status).toBe(403);
    await change(`${url}/api/settings`, 'POST', { theme: 'github-light' });
    expect(await (await fetch(`${url}/`)).text()).toContain('"theme":"github-light"');
    // the page arrives at its size, as lens's does
    expect(await (await fetch(`${url}/`)).text()).toContain('<html lang="en">');
    await change(`${url}/api/settings`, 'POST', { uiZoom: 125 });
    expect(await (await fetch(`${url}/`)).text()).toContain('<html lang="en" style="zoom:1.25;--ui-zoom:1.25">');
  });

  test('timings: the page’s and its plan’s steps are kept, nothing else; a send to a waiting agent is timed', async () => {
    const { url } = await serve();
    const stamp = (await (await fetch(`${url}/api/stamp`)).json()) as { build: string };
    expect(stamp.build).toBeString();
    expect(await (await fetch(`${url}/`)).text()).toContain(`"build":"${stamp.build}"`);
    await change(`${url}/api/timings`, 'POST', {
      timings: [
        { side: 'page', name: 'plan ready', ms: 80, detail: 'sample rev 1' },
        { side: 'plan', name: 'mark changes', ms: 4 },
        { side: 'server', name: 'forged', ms: 1 },
        { side: 'page', name: 'bad', ms: -1 },
      ],
    });
    const listening = fetch(`${plan(url)}/listen`);
    await Bun.sleep(50);
    await change(`${plan(url)}/send`, 'POST', { kind: 'feedback', message: 'Hi.' });
    await listening;
    const lines = readFileSync(join(process.env.FLOORPLAN_HOME!, 'timings.jsonl'), 'utf8');
    const names = lines
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { side?: string; name?: string })
      .filter((line) => line.name)
      .map((line) => `${line.side} ${line.name}`);
    expect(names).toContain('page plan ready');
    expect(names).toContain('plan mark changes');
    expect(names).toContain('server send → listen');
    expect(names).toContain('server start');
    expect(names).not.toContain('server forged');
    expect(names).not.toContain('page bad');
  });

  test('a reply to an ended plan is not posted, and says so', async () => {
    const { url } = await serve();
    await change(`${plan(url)}/send`, 'POST', { kind: 'end' });
    const answer = await change(`${plan(url)}/reply`, 'POST', { text: 'Built it.' });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ ended: true });
  });

  test('a reply says whether a tab shows the plan: one holding its stamp, until that tab goes', async () => {
    const { url } = await serve({ viewGraceMs: 0 });
    const replied = async (): Promise<unknown> =>
      (await change(`${plan(url)}/reply`, 'POST', { text: 'Updated.' })).json();
    expect(await replied()).toEqual({ ok: true, viewing: false });

    // a tab holds the stamp under the plan it shows; the reply's change answers it, and it asks again
    const hold = async (tab: AbortController): Promise<{ done: Promise<unknown> }> => {
      const { stamp } = (await (await fetch(`${url}/api/stamp`)).json()) as { stamp: string };
      const held = fetch(`${url}/api/stamp?since=${encodeURIComponent(stamp)}&plan=sample`, { signal: tab.signal });
      await Bun.sleep(50);
      return { done: held.catch(() => null) };
    };
    const held = await hold(new AbortController());
    expect(await replied()).toEqual({ ok: true, viewing: true });
    await held.done;

    // a closed tab's request aborts, and the plan is unseen at once
    const tab = new AbortController();
    const closing = await hold(tab);
    tab.abort();
    await closing.done;
    await Bun.sleep(20);
    expect(await replied()).toEqual({ ok: true, viewing: false });
  });

  test('a new server counts a plan as shown at first, while open tabs reconnect', async () => {
    const { url } = await serve();
    expect(await (await change(`${plan(url)}/reply`, 'POST', { text: 'Hi.' })).json()).toEqual({
      ok: true,
      viewing: true,
    });
  });

  test('a required decision is kept, and holds a build until it is answered', async () => {
    const { url } = await serve();
    const decisions = [
      { id: 'storage', title: 'Where?', kind: 'choice', required: true, options: [{ value: 'a', label: 'A' }] },
    ];
    await change(`${plan(url)}/answers`, 'POST', { decisions, answers: {}, defaults: {} });
    const view = (await (await fetch(plan(url))).json()) as PlanView;
    expect(view.state.decisions[0]?.required).toBe(true);
    const held = await change(`${plan(url)}/send`, 'POST', { kind: 'build' });
    expect(held.status).toBe(400);
    expect(((await held.json()) as { error: string }).error).toBe('answer first: Where? (required)');
    await change(`${plan(url)}/answers`, 'POST', { decisions, answers: { storage: 'a' }, defaults: {} });
    expect((await change(`${plan(url)}/send`, 'POST', { kind: 'build' })).status).toBe(200);
  });

  test('bad input is a 400 with a reason', async () => {
    const { url } = await serve();
    const empty = await change(`${plan(url)}/send`, 'POST', { kind: 'feedback', message: '' });
    expect(empty.status).toBe(400);
    expect(((await empty.json()) as { error: string }).error).toContain('nothing new to send');
    expect((await change(`${plan(url)}/send`, 'POST', { kind: 'deploy' })).status).toBe(400);
    expect((await change(`${url}/api/plans/..%2fx/send`, 'POST', { kind: 'build' })).status).toBe(400);
    expect((await change(`${url}/api/plans/%E0%A4%A/send`, 'POST', { kind: 'build' })).status).toBe(400);
    expect((await fetch(`${url}/plan/%E0%A4%A.html`)).status).toBe(400);
  });

  test('plans are listed by name, and nothing outside .floorplan/ is a plan', async () => {
    const { root, url } = await serve();
    mkdirSync(join(root, '.lavish'));
    writeFileSync(join(root, '.lavish', 'old.html'), '<p>old</p>');
    const plans = (await (await fetch(`${url}/api/plans`)).json()) as PlanSummary[];
    expect(plans.map((item) => item.name)).toEqual(['sample']);
    expect((await fetch(`${url}/lavish/old.html`)).status).toBe(404);
  });
});

describe('clearing saved data', () => {
  /** A second plan, built: the only kind of plan a clear takes */
  async function builtPlan(root: string, url: string, name = 'old'): Promise<void> {
    writeFileSync(join(root, '.floorplan', `${name}.html`), '<html><body><main>old</main></body></html>');
    mkdirSync(join(root, '.floorplan', `${name}.assets`));
    writeFileSync(join(root, '.floorplan', `${name}.assets`, 'logo.svg'), '<svg/>');
    expect((await change(`${url}/api/plans/${name}/send`, 'POST', { kind: 'build' })).status).toBe(200);
  }
  const kinds = async (url: string, query = ''): Promise<ClearKindInfo[]> =>
    (await (await fetch(`${url}/api/clear${query}`)).json()) as ClearKindInfo[];

  test('lists closed plans only, with what goes; "this" only for a closed plan', async () => {
    const { root, url } = await serve();
    await builtPlan(root, url);
    const [plans] = await kinds(url, '?plan=old');
    expect(plans!.id).toBe('plans');
    expect(plans!.plans.all).toEqual({
      count: 1,
      paths: ['.floorplan/old.html', '.floorplan/old.assets/', '.floorplan/old/'],
    });
    expect(plans!.plans.this?.count).toBe(1);
    // the open plan isn't offered
    expect(Object.keys((await kinds(url, '?plan=sample'))[0]!.plans)).toEqual(['all']);
  });

  test('clears a closed plan whole, leaves the open one, and the page hears it', async () => {
    const { root, url } = await serve();
    await builtPlan(root, url);
    const { stamp } = (await (await fetch(`${url}/api/stamp`)).json()) as { stamp: string };
    const answer = await change(`${url}/api/clear`, 'POST', { plan: 'old', picks: { plans: 'this' } });
    expect(answer.status).toBe(200);
    expect(((await answer.json()) as { cleared: Record<string, { count: number }> }).cleared.plans!.count).toBe(1);
    for (const path of ['old.html', 'old.assets', 'old'])
      expect(existsSync(join(root, '.floorplan', path))).toBe(false);
    expect(existsSync(join(root, '.floorplan', 'sample.html'))).toBe(true);
    const plans = (await (await fetch(`${url}/api/plans`)).json()) as PlanSummary[];
    expect(plans.map((item) => item.name)).toEqual(['sample']);
    expect(((await (await fetch(`${url}/api/stamp`)).json()) as { stamp: string }).stamp).not.toBe(stamp);
  });

  test('an open plan, an unknown kind or scope is refused before anything goes', async () => {
    const { root, url } = await serve();
    await builtPlan(root, url);
    const open = await change(`${url}/api/clear`, 'POST', { plan: 'sample', picks: { plans: 'this' } });
    expect(open.status).toBe(400);
    expect(((await open.json()) as { error: string }).error).toContain("sample isn't built or ended");
    const bad = await change(`${url}/api/clear`, 'POST', { picks: { plans: 'all', settings: 'all' } });
    expect(bad.status).toBe(400);
    expect((await change(`${url}/api/clear`, 'POST', { picks: { timings: 'this' } })).status).toBe(400);
    expect(existsSync(join(root, '.floorplan', 'old.html'))).toBe(true);
  });

  test('timings are every repository’s, cleared whole', async () => {
    const { url } = await serve();
    const file = join(process.env.FLOORPLAN_HOME!, 'timings.jsonl');
    mkdirSync(process.env.FLOORPLAN_HOME!, { recursive: true });
    appendFileSync(file, '{"at":"x","run":"r","side":"cli","name":"a","ms":1}\n');
    const timings = (await kinds(url)).find((kind) => kind.id === 'timings')!;
    // the server records its own steps there too
    expect(timings.plans.all?.count).toBeGreaterThan(0);
    expect((await change(`${url}/api/clear`, 'POST', { picks: { timings: 'all' } })).status).toBe(200);
    expect(existsSync(file)).toBe(false);
  });
});

describe('the update check', () => {
  const updateFile = () => join(process.env.FLOORPLAN_HOME!, 'update.json');
  const stampUpdate = async (url: string) =>
    ((await (await fetch(`${url}/api/stamp`)).json()) as { update: string | null }).update;
  const pageUpdate = async (url: string) =>
    (
      JSON.parse((await (await fetch(`${url}/`)).text()).match(/id="planner-data"[^>]*>([^<]*)</)![1]!) as {
        update: string | null;
      }
    ).update;
  const until = async (done: () => boolean): Promise<void> => {
    for (let tries = 0; tries < 100 && !done(); tries++) await Bun.sleep(10);
    expect(done()).toBe(true);
  };
  afterEach(() => {
    rmSync(updateFile(), { force: true });
    saveSettings({ updateCheck: true });
  });

  test('asks once at start, and the page and the stamp name the newer release', async () => {
    let asked = 0;
    const { url } = await serve({
      version: '0.4.0',
      latestVersion: async () => {
        asked++;
        return '0.5.0';
      },
    });
    await until(() => readUpdate()?.latest === '0.5.0');
    expect(asked).toBe(1);
    expect(await stampUpdate(url)).toBe('0.5.0');
    expect(await pageUpdate(url)).toBe('0.5.0');
  });

  test('a second server within the day asks no one; the same version is no news', async () => {
    saveUpdate({ checkedAt: Date.now(), latest: '0.4.0' });
    let asked = 0;
    const { url } = await serve({ version: '0.4.0', latestVersion: async () => String(++asked) });
    await Bun.sleep(50);
    expect(asked).toBe(0);
    expect(await stampUpdate(url)).toBeNull();
  });

  test('checks off: no request, nothing shown, even with a newer release on file', async () => {
    const { url } = await serve({ version: '0.4.0', latestVersion: async () => '0.5.0' });
    await until(() => readUpdate()?.latest === '0.5.0');
    await change(`${url}/api/settings`, 'POST', { updateCheck: false });
    expect(await stampUpdate(url)).toBeNull();
    expect(await pageUpdate(url)).toBeNull();
  });

  test('from a checkout nothing is checked or shown', async () => {
    saveUpdate({ checkedAt: 0, latest: '99.0.0' });
    const { url } = await serve({ latestVersion: null });
    await Bun.sleep(50);
    expect(readUpdate()).toEqual({ checkedAt: 0, latest: '99.0.0' });
    expect(await stampUpdate(url)).toBeNull();
  });
});
