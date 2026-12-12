#!/usr/bin/env bun
// The `floorplan` command. Everything but `serve` and `guide` talks to this repository's server,
// starting it when needed.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { agentState, formatSeconds, workingFor } from '../shared/agent.ts';
import { plural } from '../shared/text.ts';
import type { Delivery, PlanSummary } from '../shared/types.ts';
import {
  call,
  clearServerInfo,
  ensureServer,
  findServer,
  listServers,
  serverCodeChanged,
  writeServerInfo,
} from './discovery.ts';
import { isBinary } from './bundle.ts';
import { clearedText, clearKinds, clearListing, clearPick, describeKinds } from './clear.ts';
import {
  DROPPED_BUILD,
  formatDelivery,
  listenClosed,
  liveMocksNote,
  mergeDeliveries,
  REPLY_ENDED,
  replyUnseen,
  SUPERSEDED,
} from './format.ts';
import guide from './guide.md' with { type: 'text' };
import { guideText, mocksPassages } from './guideText.ts';
import { findRoot, planArg, planFile, PlannerError, relPath } from './paths.ts';
import { rememberedPort, rememberPort } from './ports.ts';
import { startServer } from './server.ts';
import { timingsReport } from './timings.ts';
import { installSkill, isNewer, latestRelease, replaceBinary } from './update.ts';
import { plannerHome, readSettings } from './settings.ts';
import { newerRelease, saveUpdate } from './updateCheck.ts';
import { confirmUninstall, installBinDirs, removeTargets, uninstallListing, uninstallTargets } from './uninstall.ts';
import pkg from '../../package.json' with { type: 'json' };
import skill from '../../skills/floorplan/SKILL.md' with { type: 'text' };

const HELP = `floorplan: plan with your agent in the browser

  floorplan open <plan> [--no-open] [--listen]
                                         show a plan (.floorplan/<plan>.html) in the planner
                                         (--listen: then listen, as listen does)
  floorplan listen <plan>             wait for the user's next send and print it
  floorplan reply <plan> <text | -> [--listen]
                                         show a reply in the planner (- reads stdin)
  floorplan end <plan>                end a plan from the agent's side
  floorplan list                      this repository's plans
  floorplan ps                        every planner running on this machine, its plans and agents
  floorplan stop [--all]              stop this repository's planner (--all: every one); agents
                                         listening on it are told to stop
  floorplan clear [<kind> --all | plans <plan>]
                                         what floorplan keeps (closed plans, timings), and
                                         clearing it
  floorplan timings [--repo <name>] [--json]
                                         how long each step took, in every repository
                                         (~/.floorplan/timings.jsonl)
  floorplan guide                     how to write a plan (for agents)
  floorplan update                    install the latest release, then stop running planners
  floorplan setup                     install the /floorplan skill (install.sh and update run it)
  floorplan uninstall [--yes]         remove the command, the skill and ~/.floorplan (asks first;
                                         plans in .floorplan/ folders stay)
  floorplan --version

<plan> is a name (editor-layout) or the file's path (.floorplan/editor-layout.html).
`;

const IDLE_MS = 30 * 60_000;

const VERSION = pkg.version;
/** The checkout this runs from, when it isn't the binary */
const CHECKOUT = join(import.meta.dir, '..', '..');
const SKILLS_DIR = join(homedir(), '.claude', 'skills');

const STOPPED =
  "STOPPED — the user stopped the planner. Stop listening, and don't start it again unless they ask. Nothing sent was lost.";

const home = (path: string): string => {
  const dir = process.env.HOME;
  return dir && path.startsWith(dir + '/') ? '~' + path.slice(dir.length) : path;
};

function duration(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** `floorplan ps`: every server on the machine, its plans, and what their agents are doing. */
async function ps(): Promise<void> {
  const servers = await listServers();
  if (servers.length === 0) return console.log('No planners are running.');
  const now = Date.now();
  const codeChanged = serverCodeChanged();
  const width = Math.max(...servers.map((server) => home(server.root).length));
  let listening = 0;
  let working = 0;
  for (const server of servers) {
    let idle = '';
    let plans: PlanSummary[] = [];
    try {
      const health = (await (await fetch(`${server.url}/health`)).json()) as { idleMs?: number };
      idle = health.idleMs === undefined ? '' : ` · idle ${duration(health.idleMs)}`;
      plans = (await (await fetch(`${server.url}/api/plans`)).json()) as PlanSummary[];
    } catch {}
    // from a checkout: a server runs the code it started with (the page rebuilds itself, the server doesn't)
    const stale =
      codeChanged !== null && codeChanged > Date.parse(server.started)
        ? ' · older than its code: floorplan stop, then open, to restart'
        : '';
    console.log(
      `${home(server.root).padEnd(width)}   ${server.url}   up ${duration(now - Date.parse(server.started))}${idle}${stale}`,
    );
    const nameWidth = Math.max(0, ...plans.map((plan) => plan.name.length));
    for (const plan of plans) {
      const agent = agentState(plan, now);
      if (agent === 'listening') listening++;
      if (agent === 'working') working++;
      const doing =
        agent === 'listening'
          ? 'agent listening'
          : agent === 'working'
            ? `agent working · ${formatSeconds(workingFor(plan, now))}`
            : 'no agent';
      console.log(`  ${plan.name.padEnd(nameWidth)}   ${plan.status.padEnd(6)}  ${doing}`);
    }
  }
  console.log(`${plural(servers.length, 'planner')} · ${plural(listening, 'agent')} listening · ${working} working`);
}

/** Stops a server and waits until it's gone, so a command run right after doesn't find it still up. */
async function stopServer(base: string, stillUp: () => Promise<unknown>): Promise<number> {
  const { told } = (await (await call(base, 'POST', '/api/stop')).json()) as { told?: number };
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && (await stillUp())) await Bun.sleep(100);
  return told ?? 0;
}

const toldText = (told: number): string => (told ? ` (told ${plural(told, 'listening agent')} to stop)` : '');

/** `floorplan stop --all`: every planner on the machine. */
async function stopAll(): Promise<void> {
  const servers = await listServers();
  if (servers.length === 0) console.log('No planners are running.');
  for (const server of servers) {
    const stillUp = async () => (await listServers()).some((other) => other.pid === server.pid);
    const told = await stopServer(server.url, stillUp).catch(() => 0);
    console.log(`Stopped ${home(server.root)}${toldText(told)}`);
  }
}

const fromCheckout = (what: string): PlannerError =>
  new PlannerError(`this floorplan runs from a checkout (${home(CHECKOUT)}); ${what}`);

/** `floorplan setup`: the skill, from the binary. */
function setup(): void {
  if (!isBinary()) throw fromCheckout('`bun run install-local` links its skill');
  const result = installSkill(skill, SKILLS_DIR);
  const dir = home(join(SKILLS_DIR, 'floorplan'));
  if (result === 'linked') console.log(`Left ${dir}: it links to a checkout (bun run uninstall-local there first).`);
  else console.log(result === 'written' ? `Installed the skill in ${dir}.` : `The skill in ${dir} is current.`);
}

/** `floorplan update`: the latest release over this binary, its skill, and every planner restarted. */
async function update(): Promise<void> {
  if (!isBinary()) throw fromCheckout('update it with `git pull && bun install` there');
  const release = await latestRelease();
  // a fresh answer: the daily check needn't ask again, and the page's notice goes once it's installed
  saveUpdate({ checkedAt: Date.now(), latest: release.version });
  if (!isNewer(release.version, VERSION)) return console.log(`floorplan ${VERSION} is the latest release.`);
  const target = realpathSync(process.execPath);
  console.log(`Downloading floorplan ${release.version}…`);
  await replaceBinary(target, release);
  console.log(`floorplan ${VERSION} → ${release.version}`);
  if (release.notes) console.log(`\n${release.notes}\n`);
  // the new binary's skill, not this one's
  spawnSync(target, ['setup'], { stdio: 'inherit' });
  // running planners still serve the old page; the next command starts the new one
  await stopAll();
}

/** Plans whose agent is still working, on every running planner: their reply will find nothing. */
async function workingPlans(): Promise<string[]> {
  const now = Date.now();
  const names: string[] = [];
  for (const server of await listServers()) {
    try {
      const plans = (await (await fetch(`${server.url}/api/plans`)).json()) as PlanSummary[];
      for (const plan of plans) if (agentState(plan, now) === 'working') names.push(plan.name);
    } catch {}
  }
  return names;
}

/** `floorplan uninstall`: the PATH link, the skill and ~/.floorplan, after asking. Plans stay. */
async function uninstall(yes: boolean): Promise<void> {
  if (!isBinary()) throw fromCheckout('`bun run uninstall-local` there removes its links');
  const targets = uninstallTargets({ home: plannerHome(), skillsDir: SKILLS_DIR, binDirs: installBinDirs() });
  if (targets.length === 0) return console.log('Nothing of floorplan is left to remove.');
  console.log(uninstallListing(targets, home, await workingPlans()));
  console.log('');
  const answer = confirmUninstall(yes, Boolean(process.stdin.isTTY), () => prompt('Remove all of this? [y/N]'));
  if (answer === 'refuse') throw new PlannerError('uninstall asks first; run it in a terminal, or add --yes');
  if (answer === 'cancel') return console.log('Nothing removed.');
  // first, so no server writes servers/ or a plan's state after the delete
  await stopAll();
  removeTargets(targets);
  console.log(`Removed ${plural(targets.length, 'path')}. floorplan is uninstalled.`);
}

function openBrowser(url: string): void {
  const [command, ...args] =
    process.platform === 'darwin'
      ? ['open', url]
      : process.platform === 'win32'
        ? ['cmd', '/c', 'start', '""', url]
        : ['xdg-open', url];
  spawn(command!, args, { stdio: 'ignore', detached: true }).unref();
}

async function readStdin(): Promise<string> {
  return await new Response(Bun.stdin.stream()).text();
}

function requireFile(root: string, name: string): void {
  if (!existsSync(planFile(root, name))) {
    throw new PlannerError(`no plan at ${relPath(root, planFile(root, name))}; write it first`);
  }
}

async function listen(root: string, name: string): Promise<void> {
  const file = relPath(root, planFile(root, name));
  let base = await ensureServer(root);
  console.error(`floorplan: listening on ${file}; this exits when the user sends something.`);
  // who this listen is: a newer one takes the plan over, and this one is told so
  const id = crypto.randomUUID().slice(0, 8);
  let again = false;
  for (;;) {
    let response: Response;
    try {
      response = await call(
        base,
        'GET',
        `/api/plans/${encodeURIComponent(name)}/listen?id=${id}${again ? '&again=1' : ''}`,
      );
      again = true;
    } catch (error) {
      if (error instanceof PlannerError) throw error;
      // the server went away (stopped or idle): what was sent is on disk, so a new one carries on
      await Bun.sleep(500);
      base = await ensureServer(root);
      continue;
    }
    if (response.status === 204) continue;
    const answer = (await response.json()) as {
      deliveries?: Delivery[];
      stopped?: boolean;
      superseded?: boolean;
      closed?: string;
      liveMocks?: boolean;
    };
    if (answer.stopped) return console.log(STOPPED);
    if (answer.superseded) return console.log(SUPERSEDED);
    if (answer.closed) return console.log(listenClosed(answer.closed, name));
    const deliveries = answer.deliveries ?? [];
    const note =
      answer.liveMocks === undefined
        ? undefined
        : liveMocksNote(answer.liveMocks, mocksPassages(guide, answer.liveMocks));
    console.log(formatDelivery(mergeDeliveries(deliveries), name, file, note));
    return;
  }
}

async function main(argv: string[]): Promise<void> {
  const flags = new Set(argv.filter((arg) => arg.startsWith('--')));
  const args = argv.filter((arg) => !arg.startsWith('--'));
  const [command, ...rest] = args;
  const cwd = process.cwd();

  if (flags.has('--version') || command === 'version') {
    if (!isBinary()) return console.log(`${VERSION} (source: ${home(CHECKOUT)})`);
    // what the daily check last heard; this asks no one
    const newer = readSettings().updateCheck ? newerRelease(VERSION) : null;
    console.log(newer ? `${VERSION} (${newer} is out: floorplan update)` : VERSION);
    return;
  }
  if (!command || command === 'help' || flags.has('--help')) {
    console.log(HELP);
    return;
  }
  if (command === 'update') return update();
  if (command === 'setup') return setup();
  if (command === 'uninstall') return uninstall(flags.has('--yes'));
  if (command === 'guide') {
    console.log(guideText(guide, readSettings().liveMocks));
    return;
  }
  if (command === 'serve') {
    const rootAt = argv.indexOf('--root');
    const root = rootAt >= 0 && argv[rootAt + 1] ? argv[rootAt + 1]! : findRoot(cwd);
    const server = await startServer(root, {
      idleMs: IDLE_MS,
      preferPort: rememberedPort(root),
      onStop: () => {
        clearServerInfo(root);
        process.exit(0);
      },
    });
    writeServerInfo(root, server.port);
    rememberPort(root, server.port);
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => server.stop());
    console.log(`floorplan serving ${root} on ${server.url}`);
    return;
  }

  if (command === 'ps') return ps();
  if (command === 'timings') {
    const repoAt = argv.indexOf('--repo');
    const repo = repoAt >= 0 ? (argv[repoAt + 1] ?? null) : null;
    if (repoAt >= 0 && !repo) throw new PlannerError('--repo needs a repository name');
    console.log(timingsReport(repo, flags.has('--json')));
    return;
  }
  if (command === 'stop' && flags.has('--all')) return stopAll();

  const root = findRoot(cwd);
  if (command === 'list') {
    const base = await findServer(root);
    const plans = base
      ? ((await (await call(base, 'GET', '/api/plans')).json()) as PlanSummary[])
      : (await import('./store.ts')).listPlans(root);
    if (plans.length === 0) console.log('No plans in .floorplan/ yet.');
    for (const plan of plans) {
      console.log(`${plan.name}  (${plan.status}, rev ${plan.revision})`);
    }
    return;
  }
  if (command === 'clear') {
    // through the server when it runs: it writes the plans, and the page hears what went
    const base = await findServer(root);
    if (rest.length === 0) {
      const kinds = base
        ? ((await (await call(base, 'GET', '/api/clear')).json()) as ReturnType<typeof describeKinds>)
        : describeKinds({ root, plan: null });
      console.log(clearListing(kinds));
      return;
    }
    const pick = clearPick(rest, flags.has('--all'));
    const plan = pick.plan ? planArg(root, cwd, pick.plan) : null;
    const picks = { [pick.kind]: plan ? 'this' : 'all' };
    const cleared = base
      ? (
          (await (await call(base, 'POST', '/api/clear', { plan, picks })).json()) as {
            cleared: ReturnType<typeof clearKinds>;
          }
        ).cleared
      : clearKinds({ root, plan }, picks);
    console.log(clearedText(pick.kind, cleared[pick.kind]!));
    return;
  }
  if (command === 'stop') {
    const base = await findServer(root);
    if (!base) console.log('No planner server is running for this repository.');
    else {
      const told = await stopServer(base, () => findServer(root));
      console.log(`Stopped.${toldText(told)}`);
    }
    return;
  }

  const target = rest[0];
  if (!target) throw new PlannerError(`${command} needs a plan: floorplan ${command} <plan>`);
  const name = planArg(root, cwd, target);
  const path = `/api/plans/${encodeURIComponent(name)}`;

  if (command === 'open') {
    requireFile(root, name);
    const base = await ensureServer(root);
    const opened = (await (await call(base, 'POST', `${path}/status`, { status: 'open' })).json()) as {
      droppedBuild?: boolean;
    };
    const url = `${base}/?plan=${encodeURIComponent(name)}`;
    if (!flags.has('--no-open')) openBrowser(url);
    console.log(`Opened ${relPath(root, planFile(root, name))} at ${url}`);
    if (opened.droppedBuild) console.log(DROPPED_BUILD);
    if (flags.has('--listen')) return listen(root, name);
    console.log(`Next: floorplan listen ${name}  (as a background task if you can)`);
    return;
  }
  if (command === 'listen') {
    requireFile(root, name);
    await listen(root, name);
    return;
  }
  if (command === 'reply') {
    requireFile(root, name);
    const text = rest[1] === '-' ? await readStdin() : rest.slice(1).join(' ');
    if (!text.trim()) throw new PlannerError('reply needs a message: floorplan reply <plan> "<text>" (or - for stdin)');
    const base = await ensureServer(root);
    const answer = (await (
      await call(base, 'POST', `${path}/reply`, { text, listen: flags.has('--listen') })
    ).json()) as {
      ended?: boolean;
      viewing?: boolean;
    };
    if (answer.ended) return console.log(REPLY_ENDED);
    // nobody can send from a closed tab: listening would wait on nothing
    if (answer.viewing === false) return console.log(replyUnseen(name));
    console.log('Replied.');
    if (flags.has('--listen')) await listen(root, name);
    return;
  }
  if (command === 'end') {
    requireFile(root, name);
    const base = await ensureServer(root);
    await call(base, 'POST', `${path}/status`, { status: 'ended' });
    console.log('Ended.');
    return;
  }
  throw new PlannerError(`unknown command ${command}; see floorplan help`);
}

main(process.argv.slice(2)).catch((error: unknown) => {
  if (error instanceof PlannerError) {
    console.error(`floorplan: ${error.message}`);
    process.exit(1);
  }
  throw error;
});
