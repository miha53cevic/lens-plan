import { describe, expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatDelivery, liveMocksNote, mergeDeliveries } from '../src/cli/format.ts';
import { mocksPassages } from '../src/cli/guideText.ts';
import guide from '../src/cli/guide.md' with { type: 'text' };
import { checkName, inside, planArg, PlannerError } from '../src/cli/paths.ts';
import {
  addComment,
  assetsStamp,
  editComment,
  ensurePlansDir,
  listPlans,
  readState,
  removeComment,
  reply,
  revisionHtml,
  send,
  setAnswers,
  syncRevision,
  setStatus,
  takeOutbox,
} from '../src/cli/store.ts';
import { systemTokens } from '../src/cli/theme.ts';
import type { Decision } from '../src/shared/types.ts';
import { tempRoot } from './helpers.ts';

const STORAGE: Decision = {
  id: 'storage',
  title: 'Where do plans live?',
  kind: 'choice',
  options: [
    { value: 'local', label: '.floorplan/' },
    { value: 'docs', label: 'docs/plans/' },
  ],
};
const TARGET = { selector: '#goal > p', label: 'Goal › Make the thing faster.', quote: null };

describe('names and paths', () => {
  test('a plan is a name or a file in .floorplan/', () => {
    const root = tempRoot();
    expect(planArg(root, root, 'sample')).toBe('sample');
    expect(planArg(root, root, '.floorplan/sample.html')).toBe('sample');
    expect(planArg(root, join(root, '.floorplan'), 'sample.html')).toBe('sample');
    expect(() => planArg(root, root, 'docs/sample.html')).toThrow(PlannerError);
  });

  test('names that could leave the folder are refused', () => {
    for (const name of ['../x', 'a/b', '.hidden', '', 'x.html']) expect(() => checkName(name)).toThrow(PlannerError);
  });

  test('inside keeps paths within the folder', () => {
    expect(inside('/a/b', 'c.png')).toBe('/a/b/c.png');
    expect(inside('/a/b', '../c')).toBeNull();
    expect(inside('/a/b', 'x/../../c')).toBeNull();
    expect(inside('/a/b', 'c\0.png')).toBeNull();
  });
});

describe('assets', () => {
  test("a plan's assets stamp is its newest file's mtime, nested ones too; 0 without the folder", () => {
    const root = tempRoot();
    expect(assetsStamp(root, 'sample')).toBe(0);
    const assets = join(root, '.floorplan', 'sample.assets');
    mkdirSync(join(assets, 'img'), { recursive: true });
    writeFileSync(join(assets, 'mock.js'), '');
    writeFileSync(join(assets, 'img', 'logo.svg'), '');
    utimesSync(join(assets, 'mock.js'), 1_000, 1_000);
    utimesSync(join(assets, 'img', 'logo.svg'), 2_000, 2_000);
    expect(assetsStamp(root, 'sample')).toBe(2_000_000);
  });
});

describe('revisions', () => {
  test('each different version of the file gets the next number; the same one keeps its', () => {
    const root = tempRoot();
    expect(syncRevision(root, 'sample').revision).toBe(1);
    expect(syncRevision(root, 'sample').revision).toBe(1);
    appendFileSync(join(root, '.floorplan/sample.html'), '<!-- 2 -->');
    expect(syncRevision(root, 'sample').revision).toBe(2);
    expect(revisionHtml(root, 'sample', 1)).not.toContain('<!-- 2 -->');
    expect(revisionHtml(root, 'sample', 2)).toContain('<!-- 2 -->');
    expect(revisionHtml(root, 'sample', 3)).toBeNull();
    expect(revisionHtml(root, 'sample', 0)).toBeNull();
  });

  test('a reply names the revision it answers with', () => {
    const root = tempRoot();
    syncRevision(root, 'sample');
    appendFileSync(join(root, '.floorplan/sample.html'), '<!-- edit -->');
    const state = reply(root, 'sample', 'Edited.');
    expect(state?.conversation.at(-1)).toMatchObject({ from: 'agent', text: 'Edited.', revision: 2 });
  });
});

describe('sending', () => {
  test('a send moves the queue into the outbox, and the outbox is handed over once', () => {
    const root = tempRoot();
    setAnswers(root, 'sample', [STORAGE], { storage: 'docs' }, {});
    addComment(root, 'sample', TARGET, 'By how much?');
    const delivery = send(root, 'sample', 'feedback', ' Close. ');
    expect(delivery).toMatchObject({ kind: 'feedback', message: 'Close.', answers: { storage: 'docs' } });
    expect(delivery.comments).toHaveLength(1);
    const state = readState(root, 'sample');
    expect(state.queue).toEqual([]);
    expect(state.status).toBe('open');
    expect(state.conversation.at(-1)).toMatchObject({
      from: 'user',
      message: 'Close.',
      comments: [{ text: 'By how much?' }],
    });
    expect(takeOutbox(root, 'sample')).toHaveLength(1);
    expect(takeOutbox(root, 'sample')).toEqual([]);
  });

  test('an empty feedback is refused; Build it and End always go', () => {
    const root = tempRoot();
    expect(() => send(root, 'sample', 'feedback', '  ')).toThrow(PlannerError);
    expect(send(root, 'sample', 'build', '').kind).toBe('build');
    expect(readState(root, 'sample').status).toBe('built');
    send(root, 'sample', 'end', '');
    expect(readState(root, 'sample').status).toBe('ended');
  });

  test('a built plan is closed: no comments or feedback, and reopening is the way back', () => {
    const root = tempRoot();
    const queued = addComment(root, 'sample', TARGET, 'kept');
    send(root, 'sample', 'build', '');
    expect(() => editComment(root, 'sample', queued.id, 'later')).toThrow(/built/);
    expect(() => removeComment(root, 'sample', queued.id)).toThrow(/built/);
    expect(() => addComment(root, 'sample', { selector: null, label: 'Plan', quote: null }, 'more')).toThrow(/built/);
    expect(() => send(root, 'sample', 'feedback', 'more')).toThrow(/floorplan open sample/);
    expect(() => send(root, 'sample', 'build', '')).toThrow(PlannerError);
  });

  test('a queued comment can be rewritten; the send records what it carried', () => {
    const root = tempRoot();
    const comment = addComment(root, 'sample', { selector: '#goal', label: 'Goal', quote: null }, 'Why?');
    expect(editComment(root, 'sample', comment.id, 'Why this?').text).toBe('Why this?');
    setAnswers(root, 'sample', [STORAGE], { storage: 'docs' }, {});
    send(root, 'sample', 'feedback', 'Close.');
    const entry = readState(root, 'sample').conversation.at(-1)!;
    expect(entry).toMatchObject({
      from: 'user',
      revision: 0,
      decided: [{ id: 'storage', title: 'Where do plans live?', answer: 'docs/plans/' }],
      comments: [{ text: 'Why this?' }],
      message: 'Close.',
    });
    expect(() => editComment(root, 'sample', comment.id, 'later')).toThrow(PlannerError);
  });

  test('answers already sent are not new: only a changed one makes something to send', () => {
    const root = tempRoot();
    setAnswers(root, 'sample', [STORAGE], { storage: 'docs' }, {});
    send(root, 'sample', 'feedback', '');
    expect(() => send(root, 'sample', 'feedback', '')).toThrow(/nothing new/);
    setAnswers(root, 'sample', [STORAGE], { storage: 'local' }, {});
    const delivery = send(root, 'sample', 'feedback', '');
    expect(delivery.answers).toEqual({ storage: 'local' });
    expect(readState(root, 'sample').conversation.at(-1)).toMatchObject({
      decided: [{ id: 'storage', answer: '.floorplan/' }],
    });
  });

  test('a send records only the decisions changed since the last, and free text as typed', () => {
    const root = tempRoot();
    const NOTE = { id: 'note', title: 'Anything else?', kind: 'text' as const, options: [] };
    setAnswers(root, 'sample', [STORAGE, NOTE], { storage: 'docs', note: 'Line one\nLine two' }, {});
    send(root, 'sample', 'feedback', '');
    expect(readState(root, 'sample').conversation.at(-1)).toMatchObject({
      decided: [
        { id: 'storage', answer: 'docs/plans/' },
        { id: 'note', answer: 'Line one\nLine two', free: true },
      ],
    });
    setAnswers(root, 'sample', [STORAGE, NOTE], { storage: 'local', note: 'Line one\nLine two' }, {});
    send(root, 'sample', 'feedback', '');
    expect(readState(root, 'sample').conversation.at(-1)!).toMatchObject({ decided: [{ id: 'storage' }] });
  });

  test('comments and answers on a plan that does not exist are refused', () => {
    const root = tempRoot();
    expect(() => addComment(root, 'nope', TARGET, 'x')).toThrow(PlannerError);
    expect(() => setAnswers(root, 'nope', [], {}, {})).toThrow(PlannerError);
  });
});

describe('ending a plan', () => {
  test('End after Build it leaves no agent working, and the build’s reply goes to the chat instead', () => {
    const root = tempRoot();
    send(root, 'sample', 'build', '');
    takeOutbox(root, 'sample');
    expect(readState(root, 'sample').taken).not.toBeNull();
    send(root, 'sample', 'end', '');
    expect(readState(root, 'sample')).toMatchObject({ status: 'ended', taken: null });
    const said = readState(root, 'sample').conversation.length;
    expect(reply(root, 'sample', 'Built it.')).toBeNull();
    expect(readState(root, 'sample').conversation).toHaveLength(said);
  });

  test('the agent ending it leaves no agent working either', () => {
    const root = tempRoot();
    send(root, 'sample', 'build', '');
    takeOutbox(root, 'sample');
    setStatus(root, 'sample', 'ended');
    expect(readState(root, 'sample').taken).toBeNull();
  });

  test('reopening drops an end nobody collected, so the next listen isn’t stopped by it', () => {
    const root = tempRoot();
    send(root, 'sample', 'end', '');
    expect(readState(root, 'sample').outbox.map((delivery) => delivery.kind)).toEqual(['end']);
    setStatus(root, 'sample', 'open');
    expect(readState(root, 'sample').outbox).toEqual([]);
    expect(reply(root, 'sample', 'Back.')).not.toBeNull();
  });

  test('reopening drops a Build it nobody collected and says so, but keeps waiting feedback', () => {
    const root = tempRoot();
    send(root, 'sample', 'feedback', 'first');
    send(root, 'sample', 'build', '');
    expect(setStatus(root, 'sample', 'open').droppedBuild).toBe(true);
    expect(readState(root, 'sample')).toMatchObject({ status: 'open' });
    expect(readState(root, 'sample').outbox.map((delivery) => delivery.kind)).toEqual(['feedback']);
    expect(setStatus(root, 'sample', 'open').droppedBuild).toBe(false);
  });
});

describe('what listen prints', () => {
  test('feedback says to update the plan only, and lists answers by label and comments by place', () => {
    const root = tempRoot();
    setAnswers(
      root,
      'sample',
      [STORAGE, { id: 'name', title: 'Name', kind: 'text', options: [] }],
      {
        storage: 'docs',
      },
      {},
    );
    addComment(root, 'sample', { ...TARGET, quote: 'faster' }, 'By how much?\nA number.');
    const text = formatDelivery(send(root, 'sample', 'feedback', ''), 'sample', '.floorplan/sample.html');
    expect(text.split('\n')[0]).toStartWith('FEEDBACK — update the plan only.');
    expect(text).toContain('- Where do plans live? (storage): docs/plans/');
    expect(text).toContain('- Name (name): not answered');
    expect(text).toContain(
      '1. On “Goal › Make the thing faster.” (`#goal > p`), quoting “faster”:\n   By how much?\n   A number.',
    );
    expect(text).toContain('floorplan reply sample');
    expect(text).toContain('--listen');
  });

  test('dictated text says so, in the message and comment headers and in the chat; typed text does not', () => {
    const root = tempRoot();
    addComment(root, 'sample', TARGET, 'Spoken.', true);
    addComment(root, 'sample', TARGET, 'Typed.');
    const delivery = send(root, 'sample', 'feedback', 'Said aloud.', true);
    const text = formatDelivery(delivery, 'sample', 'x');
    expect(text).toContain('## Message (dictated: may contain mishearings)\nSaid aloud.');
    expect(text).toContain('1. On “Goal › Make the thing faster.” (`#goal > p`) (dictated: may contain mishearings):');
    expect(text).toContain('2. On “Goal › Make the thing faster.” (`#goal > p`):');
    expect(readState(root, 'sample').conversation.at(-1)).toMatchObject({ dictated: true });
    // an empty message isn't dictated, whatever the page said
    const plain = formatDelivery(send(root, 'sample', 'feedback', 'Typed this.'), 'sample', 'x');
    expect(plain).toContain('## Message\nTyped this.');
    expect(mergeDeliveries([delivery, send(root, 'sample', 'feedback', 'And this.')]).dictated).toBe(true);
  });

  test('a Live mocks note carries one version’s passages, before Next', () => {
    const live = mocksPassages(guide, true);
    expect(live).toContain('Live mocks are on');
    expect(live).not.toContain('renderToStaticMarkup');
    expect(live).not.toContain('<!--');
    const fit = mocksPassages(guide, false);
    expect(fit).toContain('renderToStaticMarkup');
    expect(fit).not.toContain('Live mocks are on');
    const root = tempRoot();
    const text = formatDelivery(send(root, 'sample', 'feedback', 'hm'), 'sample', 'x', liveMocksNote(true, live));
    expect(text).toContain('## Live mocks is now on');
    expect(text.indexOf('## Live mocks is now on')).toBeGreaterThan(text.indexOf('## Message'));
    expect(text.indexOf('## Live mocks is now on')).toBeLessThan(text.indexOf('Next:'));
  });

  test('a default is the plan’s recommendation, never an answer', () => {
    const root = tempRoot();
    setAnswers(root, 'sample', [STORAGE], {}, { storage: 'local' });
    // nothing the reader picked: a feedback with nothing else is empty
    expect(() => send(root, 'sample', 'feedback', '')).toThrow(PlannerError);
    const feedback = formatDelivery(send(root, 'sample', 'feedback', 'hm'), 'sample', 'x');
    expect(feedback).toContain('- Where do plans live? (storage): not answered (the plan recommends: .floorplan/)');
    expect(readState(root, 'sample').conversation.at(-1)).toMatchObject({ message: 'hm', decided: [] });
    const build = formatDelivery(send(root, 'sample', 'build', ''), 'sample', 'x');
    expect(build).toContain("not answered; build the plan's recommendation: .floorplan/");
  });

  test('a required decision holds only a build, until the reader answers it', () => {
    const root = tempRoot();
    const required: Decision = { ...STORAGE, required: true };
    setAnswers(root, 'sample', [required], {}, { storage: 'local' });
    expect(() => send(root, 'sample', 'build', '')).toThrow('answer first: Where do plans live? (required)');
    // talking it through still goes, and says which one holds the build
    const feedback = formatDelivery(send(root, 'sample', 'feedback', 'why?'), 'sample', 'x');
    expect(feedback).toContain('- Where do plans live? (storage, required): not answered');
    setAnswers(root, 'sample', [required], { storage: 'docs' }, { storage: 'local' });
    expect(send(root, 'sample', 'build', '').kind).toBe('build');
  });

  test('a required decision never holds End', () => {
    const root = tempRoot();
    setAnswers(root, 'sample', [{ ...STORAGE, required: true }], {}, {});
    expect(send(root, 'sample', 'end', '').kind).toBe('end');
  });

  test('a send taken by listen means the agent is working, until it replies; an end never is', () => {
    const root = tempRoot();
    send(root, 'sample', 'feedback', 'go');
    expect(readState(root, 'sample').taken).toBeNull();
    takeOutbox(root, 'sample');
    expect(readState(root, 'sample').taken).toBeString();
    reply(root, 'sample', 'done');
    expect(readState(root, 'sample').taken).toBeNull();
    send(root, 'sample', 'end', '');
    takeOutbox(root, 'sample');
    expect(readState(root, 'sample').taken).toBeNull();
  });

  test('several waiting sends read as the last one, with every comment and message', () => {
    const root = tempRoot();
    addComment(root, 'sample', TARGET, 'one');
    const first = send(root, 'sample', 'feedback', 'first');
    const second = send(root, 'sample', 'build', 'go');
    const merged = mergeDeliveries([first, second]);
    expect(merged.kind).toBe('build');
    expect(merged.comments.map((comment) => comment.text)).toEqual(['one']);
    expect(merged.message).toBe('first\n\ngo');
    expect(formatDelivery(merged, 'sample', 'x').split('\n')[0]).toStartWith('BUILD');
  });
});

describe('the plans folder', () => {
  test('gets its own * .gitignore', () => {
    const root = tempRoot();
    ensurePlansDir(root);
    expect(readFileSync(join(root, '.floorplan/.gitignore'), 'utf8')).toBe(
      '# floorplan working files: never commit\n*\n',
    );
  });

  test('lists the plans, newest first', () => {
    const root = tempRoot();
    writeFileSync(join(root, '.floorplan/older.html'), '<p>x</p>');
    utimesSync(join(root, '.floorplan/older.html'), new Date(2000, 0, 1), new Date(2000, 0, 1));
    expect(listPlans(root).map((plan) => plan.name)).toEqual(['sample', 'older']);
  });
});

describe('theme', () => {
  test('the light block follows the system theme and gets light inputs', () => {
    const css = systemTokens(":root {\n  --a: 1;\n}\n:root[data-appearance='light'] {\n  --b: 2;\n}\n");
    expect(css).toContain(
      '@media (prefers-color-scheme: light) {\n  :root:not([data-appearance]) {\n  --code-bg: #ffffff;',
    );
    expect(css).toContain('--b: 2;');
    expect(css).toContain(":root[data-appearance='light'] {");
    expect(() => systemTokens(':root {}')).toThrow(PlannerError);
  });
});
