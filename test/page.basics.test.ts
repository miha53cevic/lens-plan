import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setAnswers } from '../src/cli/store.ts';
import type { Decision } from '../src/shared/types.ts';
import {
  $,
  $$,
  click,
  fromSdk,
  must,
  openPage,
  startPlanner,
  state,
  stopPlanner,
  text,
  type,
  until,
  type Planner,
} from './fixtures/page.ts';

const STORAGE: Decision = {
  id: 'storage',
  title: 'Where do plans live?',
  kind: 'choice',
  options: [
    { value: 'local', label: '.floorplan/' },
    { value: 'docs', label: 'docs/plans/' },
  ],
};

let planner: Planner;
beforeAll(async () => {
  planner = await startPlanner();
  await openPage(planner, '?plan=sample');
});
afterAll(() => stopPlanner(planner));

describe('the planner page', () => {
  test('frames the plan at its revision, names it in the top bar and the tab', async () => {
    const frame = await until(() => $('[data-part=frame]'));
    expect(frame.getAttribute('src')).toBe('/plan/sample.html?rev=1&assets=0');
    expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(text('#plan-menu')).toContain('sample');
    expect(document.title).toBe('sample · floorplan');
    expect(must('[data-part=dock]').dataset.agent).toBe('none');
  });

  test('the first plan shows as a skeleton until its SDK has painted, then the frame takes its place', async () => {
    // nothing behind it: the plan's shape stands in, not a loading line over an empty pane
    expect($('[data-part=plan-skeleton]')).not.toBeNull();
    expect($('[data-part=loading]')).toBeNull();
    expect(must('[data-part=frame]').className).toContain('opacity-0');
    // ready is not enough: the frame hasn't had init yet (theme, picks, marks, scroll)
    await fromSdk({ type: 'ready', decisions: [], answers: {} });
    expect($('[data-part=plan-skeleton]')).not.toBeNull();
    expect(must('[data-part=frame]').className).toContain('opacity-0');
    await fromSdk({ type: 'painted' });
    await until(() => !$('[data-part=plan-skeleton]'), 'the skeleton gone');
    expect(must('[data-part=frame]').className).not.toContain('opacity-0');
  });

  test('lists the plan’s decisions once its SDK is ready', async () => {
    await fromSdk({ type: 'ready', decisions: [STORAGE], answers: { storage: 'local' } });
    await click('#drawer-decisions');
    await until(() => $$('[data-part=decision]').length === 1, 'the decision');
    expect(text('[data-part=decision]')).toContain('Where do plans live?');
  });

  test('an answer picked in the plan shows in the drawer and is saved', async () => {
    await fromSdk({ type: 'answers', answers: { storage: 'docs' }, changed: ['storage'] });
    await until(() => text('[data-part=decision]').includes('docs/plans/'), 'the answer');
    await until(() => state(planner).answers.storage === 'docs', 'the answer saved');
  });

  test('a pick turns the composer into the comment; it is listed in the composer and can be taken out', async () => {
    await fromSdk({ type: 'pick', target: { selector: '#goal > p', label: 'Goal › Make it faster.', quote: null } });
    expect(must('[data-part=composer]').dataset.mode).toBe('comment');
    expect(text('[data-part=composer-mode]')).toContain('Goal › Make it faster.');
    await type('[name=pick-text]', 'By how much?');
    await click('[data-part=add-comment]');
    await until(() => state(planner).queue.length === 1, 'the queued comment');
    expect(state(planner).queue.map((comment) => comment.text)).toEqual(['By how much?']);
    // back to the message; its comments chip counts it, the list folded until the chip unfolds it
    await until(() => must('[data-part=composer]').dataset.mode === 'message', 'the message box');
    expect(await until(() => $('[data-part=chip-comments]')?.textContent)).toBe('1 comment');
    expect($('[data-part=queued-comment]')).toBeNull();
    await click('[data-part=chip-comments]');
    expect(must('[data-part=chip-comments]').getAttribute('aria-expanded')).toBe('true');
    // the list is in the composer's card, not a card of its own
    expect(must('[data-part=composer] [data-part=tray]')).not.toBeNull();

    await click(must('[data-part=queued-comment] [data-part=remove-comment]'));
    await until(() => state(planner).queue.length === 0, 'the comment taken out');
    // nothing queued: no list, no chip
    await until(() => !$('[data-part=tray]') && !$('[data-part=chip-comments]'), 'the list gone');
  });

  test('Send feedback sends the message and shows it in the conversation', async () => {
    await type('[name=message]', 'Looks close.');
    await click('[data-part=send]');
    await until(() => state(planner).outbox.length === 1, 'the send');
    expect(state(planner).outbox[0]).toMatchObject({ kind: 'feedback', message: 'Looks close.' });
    // what was sent is in the chat
    await click('#drawer-chat');
    await until(() => $$('[data-part=user-send]').length === 1, 'the conversation');
    expect((must('[name=message]') as HTMLTextAreaElement).value).toBe('');
  });

  test('the agent’s reply shows without a reload', async () => {
    // as the agent does: through the server, which tells the page at once (happy-dom owns fetch here)
    const cli = join(import.meta.dir, '..', 'src', 'cli', 'cli.ts');
    const env = { ...process.env, FLOORPLAN_HOME: planner.home };
    expect(Bun.spawnSync(['bun', cli, 'reply', 'sample', 'Added numbers.'], { cwd: planner.root, env }).exitCode).toBe(
      0,
    );
    await until(() => text('[data-part=agent-reply]').includes('Added numbers.'), 'the reply');
  });

  test("a rebuilt asset reloads the plan's frame at the same revision", async () => {
    const before = must('[data-part=frame]').getAttribute('src') ?? '';
    const revision = /rev=(\d+)/.exec(before)?.[1];
    mkdirSync(join(planner.root, '.floorplan', 'sample.assets'), { recursive: true });
    writeFileSync(join(planner.root, '.floorplan', 'sample.assets', 'mock.js'), 'mock');
    await until(() => /&assets=[1-9]/.test($('[data-part=frame]')?.getAttribute('src') ?? ''), 'a new frame');
    expect(must('[data-part=frame]').getAttribute('src')).toContain(`rev=${revision}&`);
  });

  test('a revision that drops every decision empties the drawer, even when a refresh brings an older view', async () => {
    await fromSdk({ type: 'ready', decisions: [STORAGE], answers: {} });
    await click('#drawer-decisions');
    await until(() => $$('[data-part=decision]').length === 1, 'the decision');
    // the new revision's plan has none; the page saves that
    await fromSdk({ type: 'ready', decisions: [], answers: {} });
    await until(() => state(planner).decisions.length === 0, 'no decisions saved');
    // a refresh that set out before the save lands with the older state (written here as it was, then a bump)
    setAnswers(planner.root, 'sample', [STORAGE], { storage: 'docs' }, {});
    const file = join(planner.root, '.floorplan', 'sample.html');
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
    await Bun.sleep(400);
    expect($$('[data-part=decision]').length).toBe(0);
  });
});
