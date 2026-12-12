// A plan's state on disk. Everything is synchronous: the server is one process, so one mutation
// runs whole before the next starts, with no locks.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  Answers,
  Comment,
  Decision,
  Delivery,
  PlanState,
  PlanSummary,
  SendKind,
  Target,
} from '../shared/types.ts';
import { answerLabel, changedAnswers, openRequired } from '../shared/answers.ts';
import { isClosed } from '../shared/status.ts';
import { checkName, planFile, PlannerError, plansDir, stateDir } from './paths.ts';

export const emptyState = (): PlanState => ({
  version: 1,
  status: 'draft',
  revision: 0,
  decisions: [],
  answers: {},
  defaults: {},
  queue: [],
  outbox: [],
  conversation: [],
  taken: null,
  sentAnswers: {},
  guideLiveMocks: null,
});

const stateFile = (root: string, name: string): string => join(stateDir(root, name), 'state.json');
const snapshotFile = (root: string, name: string, revision: number): string =>
  join(stateDir(root, name), 'revisions', `${revision}.html`);

export const newId = (): string => randomUUID().slice(0, 8);
const now = (): string => new Date().toISOString();

export function readState(root: string, name: string): PlanState {
  const file = stateFile(root, name);
  if (!existsSync(file)) return emptyState();
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as PlanState;
  if (parsed.version !== 1) throw new PlannerError(`${file} is from a newer floorplan`);
  return { ...emptyState(), ...parsed };
}

function writeState(root: string, name: string, state: PlanState): void {
  const file = stateFile(root, name);
  mkdirSync(stateDir(root, name), { recursive: true });
  // a rename is atomic, so a crash mid-write never leaves half a file for the next read
  writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2));
  renameSync(`${file}.tmp`, file);
}

function change(root: string, name: string, edit: (state: PlanState) => void): PlanState {
  requirePlan(root, name);
  const state = readState(root, name);
  edit(state);
  writeState(root, name, state);
  return state;
}

const IGNORE = '# floorplan working files: never commit\n*\n';

/** `.floorplan/` with its own `*` .gitignore, as lens's `.lens/` has: nothing to add to the repo's, nothing in git. */
export function ensurePlansDir(root: string): void {
  const dir = plansDir(root);
  mkdirSync(dir, { recursive: true });
  const ignore = join(dir, '.gitignore');
  if (!existsSync(ignore)) writeFileSync(ignore, IGNORE);
}

function planExists(root: string, name: string): boolean {
  return existsSync(planFile(root, name));
}

export function requirePlan(root: string, name: string): void {
  if (!planExists(root, name)) throw new PlannerError(`no plan named ${name} in .floorplan/`);
}

/**
 * Snapshots the plan's file into `state` when it differs from the last snapshot, so each version
 * the agent saves gets a number and the page can mark what changed since the one before. True
 * when it took one: the caller writes the state.
 */
function snapshot(root: string, name: string, state: PlanState): boolean {
  const html = readFileSync(planFile(root, name), 'utf8');
  const last = state.revision > 0 ? snapshotFile(root, name, state.revision) : null;
  if (last && existsSync(last) && readFileSync(last, 'utf8') === html) return false;
  state.revision += 1;
  mkdirSync(join(stateDir(root, name), 'revisions'), { recursive: true });
  writeFileSync(snapshotFile(root, name, state.revision), html);
  return true;
}

/** The plan's state, with a new revision when its file changed since the last snapshot. */
export function syncRevision(root: string, name: string): PlanState {
  requirePlan(root, name);
  const state = readState(root, name);
  if (snapshot(root, name, state)) writeState(root, name, state);
  return state;
}

/** A saved revision's HTML, or null when there's no such snapshot. */
export function revisionHtml(root: string, name: string, revision: number): string | null {
  if (!Number.isInteger(revision) || revision < 1) return null;
  const file = snapshotFile(root, name, revision);
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
}

export function setAnswers(
  root: string,
  name: string,
  decisions: Decision[],
  answers: Answers,
  defaults: Answers,
): PlanState {
  return change(root, name, (state) => {
    state.decisions = decisions;
    state.answers = answers;
    state.defaults = defaults;
  });
}

/** A built or ended plan takes nothing more; `floorplan open` reopens it. */
function requireOpen(root: string, name: string): void {
  requirePlan(root, name);
  const { status } = readState(root, name);
  if (isClosed(status)) {
    throw new PlannerError(`this plan is ${status}: run floorplan open ${name} to reopen it`);
  }
}

export function addComment(root: string, name: string, target: Target, text: string, dictated = false): Comment {
  requireOpen(root, name);
  const comment: Comment = { id: newId(), target, text, at: now(), ...(dictated && { dictated: true as const }) };
  change(root, name, (state) => {
    state.queue.push(comment);
  });
  return comment;
}

/** A queued comment, rewritten before it's sent. A sent one is the agent's and stays as it was. */
/** `dictated`: the rewrite took a take; a comment once dictated stays so */
export function editComment(root: string, name: string, id: string, text: string, dictated = false): Comment {
  requireOpen(root, name);
  const comment = readState(root, name).queue.find((queued) => queued.id === id);
  if (!comment) throw new PlannerError('no such comment waiting to be sent');
  const next: Comment = { ...comment, text, ...(dictated && { dictated: true as const }) };
  change(root, name, (state) => {
    state.queue = state.queue.map((queued) => (queued.id === id ? next : queued));
  });
  return next;
}

export function removeComment(root: string, name: string, id: string): PlanState {
  requireOpen(root, name);
  return change(root, name, (state) => {
    state.queue = state.queue.filter((comment) => comment.id !== id);
  });
}

/**
 * Turns what the page has queued into one delivery for `listen`. Answers go along with every
 * send, so the agent always sees the decisions as they stand.
 */
export function send(root: string, name: string, kind: SendKind, message: string, dictated = false): Delivery {
  // ending is always allowed: it's how a built plan is closed for good
  if (kind === 'end') requirePlan(root, name);
  else requireOpen(root, name);
  const state = readState(root, name);
  const text = message.trim();
  const changed = changedAnswers(state.decisions, state.answers, state.sentAnswers);
  if (kind === 'feedback' && !text && state.queue.length === 0 && changed.length === 0) {
    throw new PlannerError('nothing new to send: add a comment, change an answer or write a message');
  }
  // only a build waits on them: talking a required decision through, or ending, never does
  const open = kind === 'build' ? openRequired(state.decisions, state.answers) : [];
  if (open.length > 0) {
    throw new PlannerError(`answer first: ${open.map((decision) => decision.title).join('; ')} (required)`);
  }
  const delivery: Delivery = {
    id: newId(),
    kind,
    revision: state.revision,
    decisions: state.decisions,
    answers: state.answers,
    defaults: state.defaults,
    comments: state.queue,
    message: text,
    ...(dictated && text && { dictated: true as const }),
    at: now(),
  };
  change(root, name, (next) => {
    next.queue = [];
    next.sentAnswers = state.answers;
    next.outbox.push(delivery);
    next.status = kind === 'build' ? 'built' : kind === 'end' ? 'ended' : 'open';
    // an ended plan has no agent working on it: one still building reports in its own chat
    if (kind === 'end') next.taken = null;
    next.conversation.push({
      from: 'user',
      kind,
      at: delivery.at,
      revision: state.revision,
      // only what changed since the last send, as Send counted it: the rest the chat showed already
      decided: changed.flatMap((decision) => {
        const raw = state.answers[decision.id];
        if (decision.kind === 'text' && typeof raw === 'string') {
          return [{ id: decision.id, title: decision.title, answer: raw.trim(), free: true }];
        }
        const answer = answerLabel(decision, raw);
        return answer ? [{ id: decision.id, title: decision.title, answer }] : [];
      }),
      comments: state.queue,
      message: text,
      ...(delivery.dictated && { dictated: true as const }),
    });
  });
  return delivery;
}

/**
 * Hands the waiting deliveries over, removing them: each goes to one agent once. Known gap: a `listen` killed
 * between this and printing them loses them (a few ms). A two-step handover (held in `handed` until the CLI
 * acknowledges them) closes it, if it's ever seen.
 */
export function takeOutbox(root: string, name: string): Delivery[] {
  const state = readState(root, name);
  if (state.outbox.length === 0) return [];
  change(root, name, (next) => {
    next.outbox = [];
    // the agent goes off to work on it, unless it was told to stop
    next.taken = state.outbox.at(-1)!.kind === 'end' ? null : now();
  });
  return state.outbox;
}

/** A listen is the agent back: whatever it took, it isn't working on it any more. Writes only when it was. */
export function clearTaken(root: string, name: string): void {
  if (readState(root, name).taken === null) return;
  change(root, name, (state) => {
    state.taken = null;
  });
}

/**
 * The Live mocks setting when it differs from the one the agent's guide was printed with, noted as
 * told so it's said once; null when it hasn't changed, or no `open` recorded it.
 */
export function takeLiveMocks(root: string, name: string, liveMocks: boolean): boolean | null {
  const known = readState(root, name).guideLiveMocks;
  if (known === null || known === liveMocks) return null;
  change(root, name, (state) => {
    state.guideLiveMocks = liveMocks;
  });
  return liveMocks;
}

/**
 * The agent's reply, shown in the planner. An ended plan takes none: the user has left it, so the
 * agent tells them in its own chat instead. Null then, and nothing is written.
 */
export function reply(root: string, name: string, text: string): PlanState | null {
  const body = text.trim();
  if (!body) throw new PlannerError('an empty reply');
  requirePlan(root, name);
  const state = readState(root, name);
  if (state.status === 'ended') return null;
  // the plan as the agent left it is the revision the reply is about
  snapshot(root, name, state);
  state.conversation.push({ from: 'agent', text: body, revision: state.revision, at: now() });
  state.taken = null;
  writeState(root, name, state);
  return state;
}

/**
 * `liveMocks`: the setting as `open` found it, so a listen can tell the agent when it has changed since.
 * `droppedBuild`: a reopen threw away a Build it no agent collected.
 */
export function setStatus(
  root: string,
  name: string,
  status: PlanState['status'],
  liveMocks?: boolean,
): PlanState & { droppedBuild: boolean } {
  let droppedBuild = false;
  const state = change(root, name, (state) => {
    state.status = status;
    if (liveMocks !== undefined) state.guideLiveMocks = liveMocks;
    if (status === 'ended') state.taken = null;
    // reopened: an end nobody collected mustn't stop the next listen, nor a build start one on an open plan
    if (status === 'open') {
      droppedBuild = state.outbox.some((delivery) => delivery.kind === 'build');
      state.outbox = state.outbox.filter((delivery) => delivery.kind === 'feedback');
    }
  });
  return { ...state, droppedBuild };
}

function htmlNames(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((file) => file.endsWith('.html'))
    .map((file) => file.slice(0, -'.html'.length))
    .filter((name) => {
      try {
        checkName(name);
        return true;
      } catch {
        return false;
      }
    });
}

/**
 * The newest mtime (ms) of any file in a plan's `<name>.assets/`, nested ones too; 0 without the folder.
 * The page puts it in the frame's address, so a rebuilt mock reloads the plan without a new revision.
 */
export function assetsStamp(root: string, name: string): number {
  const dir = join(plansDir(root), `${checkName(name)}.assets`);
  if (!existsSync(dir)) return 0;
  let newest = 0;
  for (const file of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    try {
      const stat = statSync(join(dir, file));
      if (stat.isFile()) newest = Math.max(newest, Math.floor(stat.mtimeMs));
    } catch {
      // removed while listed: it changes nothing shown
    }
  }
  return newest;
}

/** The repo's plans, newest first. */
export function listPlans(root: string): PlanSummary[] {
  const plans: PlanSummary[] = htmlNames(plansDir(root)).map((name) => {
    const state = readState(root, name);
    return {
      name,
      listening: false,
      taken: state.taken,
      status: state.status,
      revision: state.revision,
      modified: statSync(planFile(root, name)).mtime.toISOString(),
    };
  });
  return plans.sort((a, b) => b.modified.localeCompare(a.modified));
}
