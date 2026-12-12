import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempRoot } from './helpers.ts';

const CLI = join(import.meta.dir, '..', 'src', 'cli', 'cli.ts');
const root = tempRoot();
const env = { ...process.env, FLOORPLAN_HOME: join(root, '.home') };

afterAll(() => {
  Bun.spawnSync(['bun', CLI, 'stop'], { cwd: root, env });
});

describe('the command', () => {
  test('guide prints the mocks paragraph the Live mocks setting picks', () => {
    const home = join(root, '.guide-home');
    const run = () =>
      Bun.spawnSync(['bun', CLI, 'guide'], { cwd: root, env: { ...env, FLOORPLAN_HOME: home } }).stdout.toString();
    const fit = run();
    expect(fit).toContain('Pick the lightest level');
    expect(fit).not.toContain('Mount the project');
    expect(fit).not.toContain('<!-- mocks');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ liveMocks: true }));
    const live = run();
    expect(live).toContain('Mount the project');
    expect(live).not.toContain('Pick the lightest level');
    expect(live).not.toContain('<!-- mocks');
    expect(live).toContain('## Decisions');
    // live mode leads the mocks section and swaps step 1; fit keeps the static render
    expect(live).toContain('Live mocks are on');
    expect(live.indexOf('Live mocks are on')).toBeLessThan(live.indexOf('A mock must look like the project'));
    expect(live).toContain('bundle the real ones with fake data');
    expect(live).not.toContain('renderToStaticMarkup');
    expect(fit).toContain('renderToStaticMarkup');
    expect(fit).not.toContain('Live mocks are on');
    // both keep the shared rules
    for (const text of [fit, live]) expect(text).toContain('Try first, pick after');
  });

  test('open --listen shows the plan, then prints the next send', async () => {
    const child = Bun.spawn(['bun', CLI, 'open', 'sample', '--no-open', '--listen'], {
      cwd: root,
      env,
      stdout: 'pipe',
      // its "listening on …" note to the agent; the test reads what it prints
      stderr: 'ignore',
    });
    const serverFile = join(root, '.floorplan', 'server.json');
    const deadline = Date.now() + 10_000;
    while (!existsSync(serverFile) && Date.now() < deadline) await Bun.sleep(50);
    const { port } = JSON.parse(readFileSync(serverFile, 'utf8')) as { port: number };
    const base = `http://127.0.0.1:${port}/api/plans/sample`;
    // the send waits until the CLI is listening, as a user's would
    while (!((await (await fetch(base)).json()) as { listening: boolean }).listening) await Bun.sleep(50);
    await fetch(`${base}/send`, {
      method: 'POST',
      headers: { 'x-planner': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'feedback', message: 'hello' }),
    });
    const out = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    expect(out).toContain('Opened .floorplan/sample.html');
    expect(out).not.toContain('Next: floorplan listen');
    expect(out).toContain('FEEDBACK');
    expect(out).toContain('hello');
  }, 20_000);

  test('a second listen takes over: the first prints STOPPED; end makes the second print ENDED', async () => {
    const listen = () =>
      Bun.spawn(['bun', CLI, 'listen', 'sample'], { cwd: root, env, stdout: 'pipe', stderr: 'ignore' });
    const first = listen();
    const { port } = JSON.parse(readFileSync(join(root, '.floorplan', 'server.json'), 'utf8')) as { port: number };
    const base = `http://127.0.0.1:${port}/api/plans/sample`;
    while (!((await (await fetch(base)).json()) as { listening: boolean }).listening) await Bun.sleep(50);
    const second = listen();
    const firstOut = await new Response(first.stdout).text();
    expect(firstOut).toStartWith('STOPPED — another listen took over');
    expect(Bun.spawnSync(['bun', CLI, 'end', 'sample'], { cwd: root, env }).exitCode).toBe(0);
    const secondOut = await new Response(second.stdout).text();
    expect(secondOut).toStartWith('ENDED — this plan is ended and closed');
    // reopened for the tests after this one
    Bun.spawnSync(['bun', CLI, 'open', 'sample', '--no-open'], { cwd: root, env });
  }, 20_000);

  test('clear lists what floorplan keeps, and clears closed plans through the server', async () => {
    const { port } = JSON.parse(readFileSync(join(root, '.floorplan', 'server.json'), 'utf8')) as { port: number };
    writeFileSync(join(root, '.floorplan', 'old.html'), '<html><body><main>old</main></body></html>');
    await fetch(`http://127.0.0.1:${port}/api/plans/old/send`, {
      method: 'POST',
      headers: { 'x-planner': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'build', message: '' }),
    });
    const run = (...args: string[]) => {
      const result = Bun.spawnSync(['bun', CLI, ...args], { cwd: root, env });
      return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
    };
    const listing = run('clear');
    expect(listing.out).toContain('.floorplan/old.html');
    expect(listing.out).not.toContain('sample.html');
    expect(run('clear', 'plans', 'sample').err).toContain("sample isn't built or ended");
    expect(run('clear', 'plans', '--all').out).toContain('Cleared 1 plan.');
    expect(existsSync(join(root, '.floorplan', 'old.html'))).toBe(false);
    expect(existsSync(join(root, '.floorplan', 'sample.html'))).toBe(true);
  }, 20_000);
});
