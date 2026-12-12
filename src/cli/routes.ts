// The server's API, one route per entry: what the page, `listen` and `reply` may ask for, and how
// each request's body is checked before it reaches the store. The server (server.ts) matches a
// request to a route and hands it what only the server knows: who listens, who views, the stamp.
import type { Answers, Decision, PlanView, SendKind, Target } from '../shared/types.ts';
import { clearKinds, describeKinds } from './clear.ts';
import { checkName, PlannerError } from './paths.ts';
import {
  addComment,
  editComment,
  listPlans,
  removeComment,
  reply,
  revisionHtml,
  send,
  setAnswers,
  setStatus,
  syncRevision,
} from './store.ts';
import { readSettings, saveSettings } from './settings.ts';
import { record, recordAll, TIMING_SIDES, type TimingSide } from './timings.ts';
import { MAX_WAV_BYTES, transcribe, whisperStatus, WhisperNotReady } from './whisper.ts';

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

export const fail = (message: string, status = 400): Response => json({ error: message }, status);

/** A URL's path segment decoded; a malformed `%` is the caller's mistake (400), not the server's. */
export function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    throw new PlannerError('a malformed URL');
  }
}

async function body<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    throw new PlannerError('the body is not JSON');
  }
}

/** A raw body up to `max` bytes; a bigger one is refused before or as it's read */
async function bytes(request: Request, max: number): Promise<Uint8Array> {
  const declared = Number(request.headers.get('content-length') ?? 0);
  if (declared > max) throw new PlannerError('the body is too large');
  const data = new Uint8Array(await request.arrayBuffer());
  if (data.byteLength > max) throw new PlannerError('the body is too large');
  return data;
}

const isString = (value: unknown): value is string => typeof value === 'string';

function commentText(value: unknown): string {
  const text = isString(value) ? value.trim().slice(0, 8000) : '';
  if (!text) throw new PlannerError('an empty comment');
  return text;
}

function parseTarget(value: unknown): Target {
  const target = value as Partial<Target> | null;
  if (!target || !isString(target.label) || !(target.selector === null || isString(target.selector))) {
    throw new PlannerError('a comment needs a target');
  }
  return {
    selector: target.selector?.slice(0, 500) ?? null,
    label: target.label.slice(0, 200),
    quote: isString(target.quote) ? target.quote.slice(0, 500) : null,
  };
}

function parseDecisions(value: unknown): Decision[] {
  if (!Array.isArray(value)) throw new PlannerError('decisions must be a list');
  return value.slice(0, 50).map((item: Partial<Decision>) => {
    if (!isString(item.id) || !isString(item.title) || !['choice', 'multi', 'text'].includes(item.kind ?? '')) {
      throw new PlannerError('a decision needs an id, a title and a kind');
    }
    const options = Array.isArray(item.options) ? item.options : [];
    return {
      id: item.id.slice(0, 100),
      title: item.title.slice(0, 200),
      kind: item.kind as Decision['kind'],
      ...(item.required === true && { required: true as const }),
      options: options
        .filter((option) => isString(option?.value) && isString(option?.label))
        .slice(0, 30)
        .map((option) => ({
          value: option.value.slice(0, 200),
          label: option.label.slice(0, 200),
          ...(isString(option.hint) && option.hint ? { hint: option.hint.slice(0, 300) } : {}),
        })),
    };
  });
}

function parseAnswers(value: unknown, decisions: Decision[]): Answers {
  const raw = (value ?? {}) as Record<string, unknown>;
  const answers: Answers = {};
  for (const decision of decisions) {
    const answer = raw[decision.id];
    if (isString(answer)) answers[decision.id] = answer.slice(0, 4000);
    else if (Array.isArray(answer)) answers[decision.id] = answer.filter(isString).map((item) => item.slice(0, 200));
  }
  return answers;
}

/** The plan a clear's "this" means: a checked name, or none */
const planParam = (value: unknown): string | null => (isString(value) && value ? checkName(value) : null);

const SEND_KINDS: SendKind[] = ['feedback', 'build', 'end'];

/** The page's posted timings: its own and its plan's steps only, a batch at most, names and details short. */
function parseTimings(value: unknown): { side: TimingSide; name: string; ms: number; detail?: string }[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 100).flatMap((raw) => {
    const item = (raw ?? {}) as Record<string, unknown>;
    const side = TIMING_SIDES.find((known) => known === item.side && (known === 'page' || known === 'plan'));
    if (!side || !isString(item.name) || typeof item.ms !== 'number' || !Number.isFinite(item.ms) || item.ms < 0)
      return [];
    return [
      {
        side,
        name: item.name.slice(0, 60),
        ms: item.ms,
        ...(isString(item.detail) && { detail: item.detail.slice(0, 200) }),
      },
    ];
  });
}

/** What only the running server knows, for the routes that need it. */
export type ApiServer = {
  root: string;
  /** Something the page shows changed: held stamps answer */
  bump(): void;
  heldStamp(since: string | null, plan: string | null, request: Request): Promise<Response>;
  /** `id`: the `floorplan listen` process; `again`: its re-ask after a hold */
  listen(name: string, request: Request, id: string | null, again: boolean): Promise<Response>;
  /** An agent waits in `listen` on the plan */
  listening(name: string): boolean;
  /** The open plan for the page (and, for the timings, when a reply reached it) */
  view(name: string): PlanView;
  /** A send was queued: a waiting `listen` gets it */
  sent(name: string): void;
  /** A reply was posted (`willListen`: `reply --listen`); whether a tab shows the plan */
  replied(name: string, willListen: boolean): boolean;
  /** The plan was ended from the agent's side: a waiting listen hears it */
  ended(name: string): void;
  /** Stops after the answer is out; how many listening agents are told */
  stop(): number;
};

type Params = { name: string; id: string };
type Handler = (server: ApiServer, request: Request, url: URL, params: Params) => Response | Promise<Response>;
type Route = { method: string; path: string; handler: Handler };

/** `:name` is a plan's name (checked), `:id` anything; every other segment matches itself. */
const ROUTES: Route[] = [
  {
    method: 'GET',
    path: 'stamp',
    handler: (server, request, url) =>
      server.heldStamp(url.searchParams.get('since'), url.searchParams.get('plan'), request),
  },
  {
    method: 'GET',
    path: 'plans',
    handler: (server) =>
      json(listPlans(server.root).map((plan) => ({ ...plan, listening: server.listening(plan.name) }))),
  },
  {
    method: 'POST',
    path: 'settings',
    handler: async (_server, request) => json(saveSettings(await body<unknown>(request))),
  },
  {
    method: 'POST',
    path: 'timings',
    handler: async (server, request) => {
      recordAll(server.root, parseTimings((await body<{ timings: unknown }>(request)).timings));
      return json({ ok: true });
    },
  },
  {
    method: 'GET',
    path: 'clear',
    handler: (server, _request, url) =>
      json(describeKinds({ root: server.root, plan: planParam(url.searchParams.get('plan')) })),
  },
  {
    method: 'POST',
    path: 'clear',
    handler: async (server, request) => {
      const input = await body<{ plan: unknown; picks: unknown }>(request);
      const picks = input.picks && typeof input.picks === 'object' ? (input.picks as Record<string, unknown>) : null;
      if (!picks) throw new PlannerError('picks must be { kind: scope }');
      const cleared = clearKinds({ root: server.root, plan: planParam(input.plan) }, picks);
      server.bump();
      return json({ cleared });
    },
  },
  {
    method: 'GET',
    path: 'integrations',
    handler: () => json({ whisper: whisperStatus() }),
  },
  {
    method: 'POST',
    path: 'voice/transcribe',
    handler: async (server, request) => {
      if (!(request.headers.get('content-type') ?? '').startsWith('audio/wav'))
        throw new PlannerError('audio/wav only');
      const wav = await bytes(request, MAX_WAV_BYTES);
      try {
        const { text, unsure, fixed, ms, seconds, model } = await transcribe(wav);
        // durations, sizes and counts only: never the audio or the text
        record(
          server.root,
          'server',
          'voice.transcribe',
          ms,
          `${seconds.toFixed(1)} s · ${model} · ${unsure.length} unsure · ${fixed.length} fixed`,
        );
        return json({ text, unsure, fixed });
      } catch (error) {
        if (error instanceof WhisperNotReady) return fail(error.message, 409);
        throw error;
      }
    },
  },
  { method: 'POST', path: 'stop', handler: (server) => json({ ok: true, told: server.stop() }) },
  { method: 'GET', path: 'plans/:name', handler: (server, _request, _url, { name }) => json(server.view(name)) },
  {
    method: 'GET',
    path: 'plans/:name/revisions/:id',
    handler: (server, _request, _url, { name, id }) => {
      const html = revisionHtml(server.root, name, Number(id));
      return html === null
        ? fail('no such revision', 404)
        : new Response(html, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
    },
  },
  {
    method: 'GET',
    path: 'plans/:name/listen',
    handler: (server, request, url, { name }) =>
      server.listen(name, request, url.searchParams.get('id')?.slice(0, 64) || null, url.searchParams.has('again')),
  },
  {
    method: 'POST',
    path: 'plans/:name/answers',
    handler: async (server, request, _url, { name }) => {
      const input = await body<{ decisions: unknown; answers: unknown; defaults: unknown }>(request);
      const decisions = parseDecisions(input.decisions);
      setAnswers(
        server.root,
        name,
        decisions,
        parseAnswers(input.answers, decisions),
        parseAnswers(input.defaults, decisions),
      );
      server.bump();
      return json({ ok: true });
    },
  },
  {
    method: 'POST',
    path: 'plans/:name/comments',
    handler: async (server, request, _url, { name }) => {
      const input = await body<{ target: unknown; text: unknown; dictated: unknown }>(request);
      const comment = addComment(
        server.root,
        name,
        parseTarget(input.target),
        commentText(input.text),
        input.dictated === true,
      );
      server.bump();
      return json(comment);
    },
  },
  {
    method: 'PATCH',
    path: 'plans/:name/comments/:id',
    handler: async (server, request, _url, { name, id }) => {
      const input = await body<{ text: unknown; dictated: unknown }>(request);
      const comment = editComment(server.root, name, id, commentText(input.text), input.dictated === true);
      server.bump();
      return json(comment);
    },
  },
  {
    method: 'DELETE',
    path: 'plans/:name/comments/:id',
    handler: (server, _request, _url, { name, id }) => {
      removeComment(server.root, name, id);
      server.bump();
      return json({ ok: true });
    },
  },
  {
    method: 'POST',
    path: 'plans/:name/send',
    handler: async (server, request, _url, { name }) => {
      const input = await body<{ kind: unknown; message: unknown; dictated: unknown }>(request);
      const kind = SEND_KINDS.find((known) => known === input.kind);
      if (!kind) throw new PlannerError('kind must be feedback, build or end');
      const delivery = send(
        server.root,
        name,
        kind,
        isString(input.message) ? input.message.slice(0, 20000) : '',
        input.dictated === true,
      );
      server.sent(name);
      return json({ id: delivery.id });
    },
  },
  {
    method: 'POST',
    path: 'plans/:name/reply',
    handler: async (server, request, _url, { name }) => {
      const input = await body<{ text: unknown; listen: unknown }>(request);
      const posted = reply(server.root, name, isString(input.text) ? input.text.slice(0, 20000) : '');
      if (!posted) {
        server.bump();
        return json({ ended: true });
      }
      return json({ ok: true, viewing: server.replied(name, input.listen === true) });
    },
  },
  {
    method: 'POST',
    path: 'plans/:name/status',
    handler: async (server, request, _url, { name }) => {
      const input = await body<{ status: unknown }>(request);
      if (input.status !== 'open' && input.status !== 'ended') throw new PlannerError('status must be open or ended');
      syncRevision(server.root, name);
      // an open is the agent's: it has just loaded the guide with the setting as it is now
      const { droppedBuild } = setStatus(
        server.root,
        name,
        input.status,
        input.status === 'open' ? readSettings().liveMocks : undefined,
      );
      if (input.status === 'ended') server.ended(name);
      else server.bump();
      return json(droppedBuild ? { ok: true, droppedBuild } : { ok: true });
    },
  },
];

const PATTERNS = ROUTES.map((route) => ({ ...route, segments: route.path.split('/') }));

/** Answers a request under `/api/`; a path or method no route has is a 404. */
export function api(server: ApiServer, request: Request, url: URL): Response | Promise<Response> {
  const parts = url.pathname.split('/').slice(2).map(decode);
  for (const route of PATTERNS) {
    if (route.method !== request.method || route.segments.length !== parts.length) continue;
    const params: Params = { name: '', id: '' };
    const matches = route.segments.every((segment, at) => {
      const part = parts[at]!;
      if (segment === ':name') params.name = part;
      else if (segment === ':id') params.id = part;
      else return segment === part;
      return part !== '';
    });
    if (!matches) continue;
    if (params.name) params.name = checkName(params.name);
    return route.handler(server, request, url, params);
  }
  return fail('not found', 404);
}
