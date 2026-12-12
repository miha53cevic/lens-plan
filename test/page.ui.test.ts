import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { fireEvent } from '@testing-library/dom';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { faviconHref, unseenFaviconHref } from '../src/shared/mark.ts';
import type { Decision } from '../src/shared/types.ts';
import {
  $,
  $$,
  click,
  fromSdk,
  key,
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
const ORDER: Decision = {
  id: 'order',
  title: 'In what order?',
  kind: 'choice',
  options: [
    { value: 'all', label: 'All at once' },
    { value: 'steps', label: 'In steps' },
  ],
};

let planner: Planner;
const settings = () => JSON.parse(readFileSync(join(planner.home, 'settings.json'), 'utf8')) as Record<string, unknown>;
const call = (path: string, method = 'POST', body?: unknown) =>
  fetch(`${planner.url}/api/plans/sample${path}`, {
    method,
    headers: { 'x-planner': '1', 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const agent = () => must('[data-part=dock]').dataset.agent;
const drawer = () => $('[data-part=drawer]');

beforeAll(async () => {
  planner = await startPlanner();
  await openPage(planner, '?plan=sample');
  await until(() => $('[data-part=frame]'));
});
afterAll(() => stopPlanner(planner));

/** The tab's icon, as the page last set it */
const iconHref = (): string | null => document.querySelector('link[rel="icon"]')?.getAttribute('href') ?? null;

describe('the shell, as lens lays it out', () => {
  test('no sidebar; the plan full width, the drawer closed, the dock over it; lens’s default theme', () => {
    expect($('[data-part=nav]')).toBeNull();
    expect(drawer()).toBeNull();
    expect($('[data-part=dock] [data-part=composer]')).not.toBeNull();
    // no status bar: the agent's state is the tab on the dock's card
    expect(must('[data-part=status]').dataset.agent).toBe('none');
    expect(document.documentElement.dataset.appearance).toBe('dark');
    expect(document.documentElement.style.getPropertyValue('--code-bg')).toBe('#23262E');
    expect(existsSync(join(planner.home, 'settings.json'))).toBe(false);
  });

  test('the theme menu has lens’s four themes and no System', () => {
    expect($$('[id^=theme-]:not(#theme-btn)').map((item) => item.id)).toEqual([
      'theme-andromeda-italic',
      'theme-github-dark',
      'theme-github-light',
      'theme-monokai',
    ]);
  });
});

describe('defaults are not answers', () => {
  test('a pre-picked option shows as the recommendation, not an answer, and sends nothing', async () => {
    await fromSdk({ type: 'ready', decisions: [STORAGE, ORDER], answers: { storage: 'local', order: 'all' } });
    await click('#drawer-decisions');
    await until(() => $$('[data-part=decision]').length === 2, 'the decisions');
    const [storage] = $$('[data-part=decision]');
    expect(storage!.dataset.answered).toBe('false');
    expect(storage!.querySelector('[data-value=local]')!.textContent).toContain('recommended');
    // the pair's Decisions side says how many are open
    expect(text('[data-part=decisions-open]')).toBe('2');
    expect((must('[data-part=send]') as HTMLButtonElement).disabled).toBe(true);
    await until(() => state(planner).defaults.storage === 'local', 'the defaults saved');
    expect(state(planner).answers).toEqual({});
  });

  test('only the decision the reader changed becomes an answer', async () => {
    await fromSdk({ type: 'answers', answers: { storage: 'docs', order: 'all' }, changed: ['storage'] });
    await until(() => state(planner).answers.storage === 'docs', 'the answer saved');
    expect(state(planner).answers).toEqual({ storage: 'docs' });
    expect($$('[data-part=decision]')[1]!.dataset.answered).toBe('false');
  });

  test('a pick in the drawer is saved and goes to the plan', async () => {
    await click(must('[data-decision-id=order] input'));
    await until(() => state(planner).answers.order !== undefined, 'the drawer answer');
    expect($$('[data-part=decision]').every((row) => row.dataset.answered === 'true')).toBe(true);
    expect(text('[data-part=chip-decisions]')).toBe('2 decisions');
    expect((must('[data-part=send]') as HTMLButtonElement).disabled).toBe(false);
  });

  test('a pick survives the plan reloading before the page has heard back', async () => {
    await click(must('[data-decision-id=order] [data-value=steps] input'));
    // the plan's frame reloads at once, before the stamp has brought the saved pick back
    await fromSdk({ type: 'ready', decisions: [STORAGE, ORDER], answers: { storage: 'local', order: 'all' } });
    expect(must('[data-decision-id=order]').dataset.answered).toBe('true');
    await until(() => state(planner).answers.order === 'steps', 'the pick saved');
    await Bun.sleep(200);
    expect(state(planner).answers.order).toBe('steps');
    // as it was, for the tests after
    await click(must('[data-decision-id=order] [data-value=all] input'));
    await until(() => state(planner).answers.order === 'all', 'answered again');
  });
});

describe('taking a choice back', () => {
  test('a picked option clicked again in the drawer clears it; Use recommended and Clear', async () => {
    const order = () => must('[data-decision-id=order]');
    await fromSdk({ type: 'ready', decisions: [STORAGE, ORDER], answers: { storage: 'local', order: 'all' } });
    await until(() => order().dataset.answered === 'true', 'the saved answer');
    await click(must('[data-decision-id=order] [data-value=all] input'));
    await until(() => order().dataset.answered === 'false', 'the answer cleared');
    await until(() => state(planner).answers.order === undefined, 'the cleared answer saved');
    expect(order().querySelector('[data-value=all]')!.className).toContain('outline-dashed');

    await click(must('[data-decision-id=order] [data-part=use-recommended]'));
    await until(() => order().dataset.answered === 'true', 'the recommendation taken');
    await until(() => state(planner).answers.order === 'all', 'the recommendation saved');
    expect(order().querySelector('[data-value=all]')!.className).not.toContain('outline-dashed');

    await click(must('[data-decision-id=order] [data-part=clear-answer]'));
    await until(() => order().dataset.answered === 'false', 'cleared again');
    // as it was, for the tests after
    await click(must('[data-decision-id=order] [data-part=use-recommended]'));
    await until(() => state(planner).answers.order === 'all', 'answered again');
  });
});

describe('comments and the message box', () => {
  test('a pick turns the composer into the comment, the message kept; Enter adds, Shift+Enter does not', async () => {
    await type('[name=message]', 'Half a thought');
    await fromSdk({ type: 'pick', target: { selector: '#goal', label: 'Goal', quote: null } });
    // the composer, not the drawer: it stays as it was
    expect(must('[data-part=composer]').dataset.mode).toBe('comment');
    expect(drawer()?.dataset.tab).toBe('decisions');
    expect(text('[data-part=composer]')).toContain('Your message is kept');
    await type('[name=pick-text]', 'Why?');
    await key('[name=pick-text]', 'Enter', { shiftKey: true });
    expect(state(planner).queue).toEqual([]);
    await key('[name=pick-text]', 'Enter');
    await until(() => state(planner).queue.length === 1, 'the comment');
    await until(() => must('[data-part=composer]').dataset.mode === 'message', 'the message back');
    expect((must('[name=message]') as HTMLTextAreaElement).value).toBe('Half a thought');
    await type('[name=message]', '');
  });

  test('a pin clicked opens its comment in the composer, its row shown; Enter saves, Delete takes it out', async () => {
    const id = state(planner).queue[0]!.id;
    await fromSdk({ type: 'comment-edit', id });
    expect(must('[data-part=composer]').dataset.mode).toBe('edit');
    expect(text('[data-part=composer-mode]')).toContain('Editing comment 1');
    expect((must('[name=edit-text]') as HTMLTextAreaElement).value).toBe('Why?');
    await type('[name=edit-text]', 'Why so?');
    await key('[name=edit-text]', 'Enter');
    await until(() => state(planner).queue[0]?.text === 'Why so?', 'the edit saved');
    // the pin unfolded the list; its row opens it the same way; Esc lets go without saving
    await click(await until(() => $('[data-part=queued-comment] [data-part=edit-comment]')));
    expect(must('[data-part=queued-comment]').dataset.editing).toBe('true');
    expect(must('[data-part=composer]').dataset.mode).toBe('edit');
    await type('[name=edit-text]', 'Not this.');
    await key('[name=edit-text]', 'Escape');
    expect(must('[data-part=composer]').dataset.mode).toBe('message');
    expect(state(planner).queue[0]?.text).toBe('Why so?');
    // another pin clicked mid-edit keeps that edit; Delete in the composer takes the comment out
    await call('/comments', 'POST', { target: { selector: '#goal', label: 'Goal', quote: null }, text: 'Drop me' });
    await until(() => $$('[data-part=queued-comment]').length === 2, 'the second comment');
    await fromSdk({ type: 'comment-edit', id });
    await type('[name=edit-text]', 'Why, so?');
    await fromSdk({ type: 'comment-edit', id: state(planner).queue[1]!.id });
    await until(() => state(planner).queue[0]?.text === 'Why, so?', 'the first edit kept');
    await until(() => text('[data-part=composer-mode]').includes('Editing comment 2'), 'the second in the composer');
    await click('[data-part=delete-comment]');
    await until(() => state(planner).queue.length === 1, 'the comment taken out');
  });

  test('the comment being edited has no × in its row; Delete takes it and its edit out, the message stays', async () => {
    await call('/comments', 'POST', { target: { selector: '#goal', label: 'Goal', quote: null }, text: 'Gone soon' });
    await until(() => $$('[data-part=queued-comment]').length === 2, 'the second comment');
    await type('[name=message]', 'Kept');
    await click($$('[data-part=queued-comment] [data-part=edit-comment]')[1]!);
    expect(must('[data-part=composer]').dataset.mode).toBe('edit');
    const rows = $$('[data-part=queued-comment]');
    expect(rows[1]!.querySelector('[data-part=remove-comment]')).toBeNull();
    expect(rows[0]!.querySelector('[data-part=remove-comment]')).not.toBeNull();
    await click('[data-part=delete-comment]');
    await until(() => state(planner).queue.length === 1, 'the comment taken out');
    await until(() => must('[data-part=composer]').dataset.mode === 'message', 'the edit gone with it');
    expect((must('[name=message]') as HTMLTextAreaElement).value).toBe('Kept');
    await type('[name=message]', '');
  });

  test('Enter sends feedback and shows Chat; with nobody listening it says so', async () => {
    expect(must('[data-part=send]').dataset.tip).toContain('Enter');
    await type('[name=message]', 'Close.');
    await key('[name=message]', 'Enter', { shiftKey: true });
    expect(state(planner).outbox).toEqual([]);
    await key('[name=message]', 'Enter');
    await until(() => state(planner).outbox.length === 1, 'the send');
    expect(state(planner).outbox[0]).toMatchObject({ kind: 'feedback', message: 'Close.' });
    // the open drawer turns to the chat, where what was sent is
    await until(() => drawer()?.dataset.tab === 'chat', 'the chat');
    await until(() => text('[data-part=agent]').includes('Sent, but no agent is listening'), 'the notice');
    expect(must('[data-part=agent]').dataset.state).toBe('none');
    // what it carried shows in the chat: the message first, then the decisions and the comments under their headers
    const sent = must('[data-part=user-send]');
    expect(sent.querySelector('[data-part=sent-message]')!.textContent).toBe('Close.');
    expect(sent.querySelector('[data-part=sent-decided]')!.textContent).toContain('2 decisions');
    expect($$('[data-part=sent-decision]').map((row) => row.textContent)).toEqual([
      'Where do plans live?docs/plans/',
      'In what order?All at once',
    ]);
    expect(text('[data-part=sent-comment]')).toBe('On “Goal”Why, so?');
    expect(sent.textContent!.indexOf('Close.')).toBeLessThan(sent.textContent!.indexOf('2 decisions'));
  });
});

describe('what changed since the previous revision', () => {
  test('the top bar counts the changes and steps through them, wrapping at both ends', async () => {
    expect($('[data-part=changes]')).toBeNull();
    await fromSdk({ type: 'changes', count: 3 });
    expect(text('[data-part=changes-count]')).toBe('3 changed');
    await click('[data-part=changes-next]');
    expect(text('[data-part=changes-count]')).toBe('1 of 3 changed');
    await click('[data-part=changes-prev]');
    expect(text('[data-part=changes-count]')).toBe('3 of 3 changed');
    await click('[data-part=changes-next]');
    expect(text('[data-part=changes-count]')).toBe('1 of 3 changed');
    await click('[data-part=changes-count]');
    expect(text('[data-part=changes-count]')).toBe('1 of 3 changed');
  });

  test('nothing changed: no stepper', async () => {
    await fromSdk({ type: 'changes', count: 0 });
    expect($('[data-part=changes]')).toBeNull();
  });
});

describe('what the agent is doing', () => {
  test('once listen takes the send, the agent is working, not gone', async () => {
    const taken = await fetch(`${planner.url}/api/plans/sample/listen`);
    expect(taken.status).toBe(200);
    await until(() => agent() === 'working', 'the working state');
    expect(must('[data-part=agent]').dataset.state).toBe('working');
    // the placeholder is shaped like the reply on its way: the name row and three lines
    expect(text('[data-part=agent]')).toMatch(/agent· writing · \d+s/);
    // the tab's seconds tick in place: it reads as plain text, no rolled-out digits in it
    expect(text('[data-part=status]')).toMatch(/^Agent working · \d+s$/);
    expect(must('[data-part=agent]').querySelectorAll('.skeleton')).toHaveLength(3);
  });

  test('a reply ends the working state; with the chat not shown it peeks over the composer, in a hidden tab the icon’s badge', async () => {
    await click('#drawer-decisions');
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    expect((await call('/reply', 'POST', { text: 'Updated **it**.' })).status).toBe(200);
    await until(() => $('[data-part=reply-peek]'), 'the peek');
    expect(text('[data-part=reply-peek-text]')).toBe('Updated it.');
    expect(iconHref()).toBe(unseenFaviconHref);
    expect(document.title).toBe('sample · floorplan');
    expect(agent()).toBe('none');
    // the chat has no count of its own
    expect(must('#drawer-chat').textContent).toBe('');

    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await until(() => iconHref() === faviconHref, 'the badge cleared');
    // the card folds back into the tab first, then the chat opens
    await click('[data-part=peek-open]');
    await until(() => !$('[data-part=reply-peek]'), 'the peek gone');
    expect(drawer()?.dataset.tab).toBe('chat');
    expect(text('[data-part=agent-reply]')).toContain('Updated');
  });

  test('a reply while the chat is shown doesn’t peek; dismissed, the peek goes', async () => {
    expect((await call('/reply', 'POST', { text: 'Seen as it came.' })).status).toBe(200);
    await until(() => text('[data-part=conversation]').includes('Seen as it came.'), 'the reply');
    expect($('[data-part=reply-peek]')).toBeNull();
    await click('#drawer-chat');
    await until(() => !drawer(), 'the drawer closed');
    expect((await call('/reply', 'POST', { text: 'One.' })).status).toBe(200);
    expect((await call('/reply', 'POST', { text: 'Two.' })).status).toBe(200);
    await until(() => text('[data-part=reply-peek]').includes('2 new'), 'two unseen');
    expect(text('[data-part=reply-peek-text]')).toBe('Two.');
    // the peek takes the tab's place, and wears its mark
    expect($('[data-part=status]')).toBeNull();
    expect($('[data-part=reply-peek] .agent-mark')).not.toBeNull();
    await click('[data-part=peek-dismiss]');
    await until(() => !$('[data-part=reply-peek]'), 'the peek dismissed');
    expect($('[data-part=status]')).not.toBeNull();
    await click('#drawer-chat');
    await until(() => drawer(), 'the drawer open');
  });

  test('Esc closes the reply: from the page, and from the message box, where the cursor stays', async () => {
    await click('#drawer-chat');
    await until(() => !drawer(), 'the drawer closed');
    expect((await call('/reply', 'POST', { text: 'Esc one.' })).status).toBe(200);
    await until(() => $('[data-part=reply-peek]'), 'the peek');
    await key('body', 'Escape');
    await until(() => !$('[data-part=reply-peek]'), 'the peek closed by Esc');

    expect((await call('/reply', 'POST', { text: 'Esc two.' })).status).toBe(200);
    await until(() => $('[data-part=reply-peek]'), 'the peek again');
    const box = must('[name=message]');
    box.focus();
    await key('[name=message]', 'Escape');
    await until(() => !$('[data-part=reply-peek]'), 'the peek closed from the box');
    expect(document.activeElement).toBe(box);
    // with no reply up, Esc leaves the box as before
    await key('[name=message]', 'Escape');
    expect(document.activeElement).not.toBe(box);
    await click('#drawer-chat');
    await until(() => drawer(), 'the drawer open');
  });

  test('the peek shows the whole reply, its lines kept; a send folds it away', async () => {
    await click('#drawer-chat');
    await until(() => !drawer(), 'the drawer closed');
    expect((await call('/reply', 'POST', { text: 'Line one.\nLine **two**.\nLine three.' })).status).toBe(200);
    await until(() => $('[data-part=reply-peek]'), 'the peek');
    expect(text('[data-part=reply-peek-text]')).toBe('Line one.\nLine two.\nLine three.');
    await type('[name=message]', 'Thanks.');
    await key('[name=message]', 'Enter');
    await until(() => !$('[data-part=reply-peek]'), 'the peek folded by the send');
    expect($('[data-part=status]')).not.toBeNull();
    if (state(planner).outbox.length) expect((await call('/listen', 'GET')).status).toBe(200);
    expect((await call('/reply', 'POST', { text: 'Noted.' })).status).toBe(200);
    await until(() => $('[data-part=peek-dismiss]'), 'the next peek');
    await click('[data-part=peek-dismiss]');
    await until(() => !$('[data-part=reply-peek]'), 'dismissed');
    await click('#drawer-chat');
    await until(() => drawer(), 'the drawer open');
  });

  test('the chat follows a new reply while at its end, and stays put when scrolled up', async () => {
    const panel = must('[data-part=drawer] [role=region]');
    // happy-dom lays nothing out: the chat is given a height to scroll
    Object.defineProperty(panel, 'scrollHeight', { value: 1000, configurable: true });
    Object.defineProperty(panel, 'clientHeight', { value: 100, configurable: true });
    const replies = () => $$('[data-part=agent-reply]').length;
    const before = replies();
    expect((await call('/reply', 'POST', { text: 'Again.' })).status).toBe(200);
    await until(() => replies() === before + 1, 'the reply');
    expect(panel.scrollTop).toBe(1000);

    panel.scrollTop = 0;
    panel.dispatchEvent(new Event('scroll'));
    expect((await call('/reply', 'POST', { text: 'Once more.' })).status).toBe(200);
    await until(() => replies() === before + 2, 'the second reply');
    expect(panel.scrollTop).toBe(0);
  });
});

describe('the agent’s replies', () => {
  const lastReply = () => $$('[data-part=agent-reply]').at(-1);
  test('a reply renders a little markdown, and never the HTML in it', async () => {
    const reply = 'Moved it to `.floorplan/`, **done**.\n- one\n- two\n<b>raw</b>';
    expect((await call('/reply', 'POST', { text: reply })).status).toBe(200);
    await until(() => lastReply()?.textContent?.includes('raw'), 'the reply');
    const last = lastReply()!;
    expect(last.querySelector('code')!.textContent).toBe('.floorplan/');
    expect(last.querySelector('b')!.textContent).toBe('done');
    expect([...last.querySelectorAll('li')].map((item) => item.textContent)).toEqual(['one', 'two']);
    expect(last.textContent).toContain('<b>raw</b>');
  });

  test('a reply with a new revision comes under its divider, and links to the changes on screen', async () => {
    const file = join(planner.root, '.floorplan', 'sample.html');
    writeFileSync(file, readFileSync(file, 'utf8').replace('</main>', '<p>More.</p></main>'));
    expect((await call('/reply', 'POST', { text: 'Added a line.' })).status).toBe(200);
    await until(() => lastReply()?.textContent?.includes('Added a line.'), 'the reply');
    const revision = state(planner).revision;
    await until(() => text('[data-part=revision-divider]').includes(`rev ${revision}`), 'the divider');
    expect(lastReply()!.previousElementSibling!.getAttribute('data-part')).toBe('revision-divider');

    // the new revision's frame is ready (as the first test's), then marks what changed
    await fromSdk({ type: 'ready', decisions: [STORAGE, ORDER], answers: { storage: 'local', order: 'all' } });
    await fromSdk({ type: 'changes', count: 2 });
    await until(() => $('[data-part=see-changes]'), 'see changes');
    expect(text('[data-part=see-changes]')).toBe('see 2 changes');
    // only the latest reply has it
    expect($$('[data-part=see-changes]')).toHaveLength(1);
    await click('[data-part=see-changes]');
    expect(text('[data-part=changes-count]')).toBe('1 of 2 changed');
  });
});

describe('a send while the agent works', () => {
  test('waits under the agent’s placeholder, marked queued; the composer says so first', async () => {
    const take = async () => {
      if (state(planner).outbox.length) expect((await call('/listen', 'GET')).status).toBe(200);
    };
    await take();
    await type('[name=message]', 'First.');
    await key('[name=message]', 'Enter');
    await until(() => state(planner).outbox.length === 1, 'the first send');
    await take();
    const busy = () =>
      $('[name=message]')?.getAttribute('placeholder')?.startsWith('The agent is on your last message');
    await until(busy, 'the busy placeholder');
    expect(must('[data-part=composer]').dataset.agent).toBe('working');
    await type('[name=message]', 'Second.');
    await key('[name=message]', 'Enter');
    await until(() => $('[data-part=user-send][data-queued]'), 'the queued send');
    const queued = must('[data-part=user-send][data-queued]');
    expect(queued.textContent).toContain('Second.');
    expect(queued.previousElementSibling!.getAttribute('data-state')).toBe('working');
    expect($$('[data-part=user-send][data-queued]')).toHaveLength(1);
    // the agent replies and takes it: it isn't queued any more
    expect((await call('/reply', 'POST', { text: 'Done.' })).status).toBe(200);
    await take();
    await until(() => !$('[data-part=user-send][data-queued]'), 'taken');
    expect((await call('/reply', 'POST', { text: 'Done too.' })).status).toBe(200);
    await until(() => !busy(), 'the agent idle');
  });
});

describe('Build it and End plan ask first', () => {
  test('Build it opens a confirm; Cancel sends nothing; confirming builds', async () => {
    await click('[data-part=build]');
    await until(() => $('[data-part=confirm][data-kind=build]'), 'the confirm');
    await click('[data-part=confirm-cancel]');
    await until(() => !$('[data-part=confirm][data-kind]'), 'the confirm closed');
    expect(state(planner).outbox).toEqual([]);
    await click('[data-part=build]');
    await click(await until(() => $('[data-part=confirm-ok]')));
    await until(() => state(planner).outbox.length === 1, 'the build');
    expect(state(planner).outbox[0]!.kind).toBe('build');
    // the agent takes it: the closed plan's dock says it's building, over the Built line
    expect((await call('/listen', 'GET')).status).toBe(200);
    const tab = await until(() => $('[data-part=status][data-agent=working]'));
    expect(tab.textContent).toContain('Agent building');
    expect(text('[data-part=dock-closed]')).toContain('Built');
    expect((await call('/reply', 'POST', { text: 'Built.' })).status).toBe(200);
    await until(() => !$('[data-part=status]'), 'the tab gone once it replied');
  });

  test('End plan is in the ⋯ menu, confirms in red, and leaves the Ended view', async () => {
    await click('#end-plan');
    const ok = await until(() => $('[data-part=confirm][data-kind=end] [data-part=confirm-ok]'));
    expect(ok.dataset.variant).toBe('danger');
    await click(ok);
    await until(() => state(planner).status === 'ended', 'the end');
    await until(() => $('[data-part=ended]'), 'the Ended view');
    expect(text('[data-part=ended]')).toContain('floorplan open sample');
    // a closed plan has no composer: one line, and how to reopen it
    expect($('[data-part=build]')).toBeNull();
    expect($('[data-part=composer]')).toBeNull();
    expect(text('[data-part=dock-closed]')).toContain('floorplan open sample');
    await click('[data-part=show-ended]');
    await until(() => $('[data-part=frame]'), 'the plan again');
  });
});

describe('the drawer and the theme, saved per machine', () => {
  test('the pair opens the drawer on a side, switches, and closes it from the side shown; saved', async () => {
    writeFileSync(
      join(planner.root, '.floorplan/sample/state.json'),
      JSON.stringify({ ...state(planner), queue: [], status: 'open' }),
    );
    await call('/comments', 'POST', { target: { selector: '#goal', label: 'Goal', quote: null }, text: 'More?' });
    await until(() => drawer(), 'the drawer open');
    if (drawer()!.dataset.tab !== 'chat') await click('#drawer-chat');
    expect(must('#drawer-chat').getAttribute('aria-pressed')).toBe('true');
    await click('#drawer-decisions');
    expect(drawer()?.dataset.tab).toBe('decisions');
    await click('#drawer-decisions');
    await until(() => !drawer(), 'the drawer closed');
    await until(() => settings().railOpen === false, 'the setting saved');
    // what's queued shows without it
    expect(await until(() => $('[data-part=chip-comments]')?.textContent)).toContain('1 comment');
    await click('#drawer-chat');
    await until(() => drawer()?.dataset.tab === 'chat', 'the drawer open on Chat');
    await until(() => settings().railOpen === true, 'saved open');
  });

  test('the drawer’s edge takes keys and a double-click, and the width is saved', async () => {
    const edge = must('[data-part=resizer]');
    expect(edge.getAttribute('role')).toBe('separator');
    expect(edge.getAttribute('aria-valuenow')).toBe('340');
    await key('[data-part=resizer]', 'ArrowLeft');
    await until(() => settings().railWidth === 360, 'wider');
    expect(drawer()!.style.width).toBe('360px');
    await key('[data-part=resizer]', 'End');
    await until(() => settings().railWidth === 280, 'the narrowest');
    fireEvent.doubleClick(edge);
    await until(() => settings().railWidth === 340, 'back to 340');
    // a drag: the width follows the pointer within the limits, and its end is saved
    const drag = (clientX: number) => {
      edge.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 1 }));
      edge.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX, pointerId: 1 }));
      edge.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }));
    };
    const right = drawer()!.getBoundingClientRect().right;
    drag(right - 500);
    await until(() => settings().railWidth === 500, 'dragged to 500');
    drag(right - 5000);
    await until(() => settings().railWidth === 720, 'the widest');
    fireEvent.doubleClick(edge);
    await until(() => settings().railWidth === 340, 'back to 340 again');
  });

  test('a theme pick paints the page and is saved', async () => {
    await click(must('#theme-github-light'));
    await until(() => settings().theme === 'github-light', 'the theme saved');
    expect(document.documentElement.dataset.appearance).toBe('light');
    expect(document.documentElement.style.getPropertyValue('--code-bg')).toBe('#fff');
  });

  test('the server hands the saved settings to a new page; old fields are dropped', async () => {
    const html = await (await fetch(`${planner.url}/`)).text();
    expect(html).toContain('"theme":"github-light"');
    expect(html).not.toContain('navOpen');
  });
});

describe('keys, as lens has them', () => {
  test('1 and 2 open, switch and close the drawer; Esc closes it; [ and ] resize it; not while typing', async () => {
    const tab = () => drawer()?.dataset.tab;
    expect(tab()).toBe('chat');
    await key('body', '2');
    expect(tab()).toBe('decisions');
    await key('body', '2');
    await until(() => !drawer(), 'closed by 2');
    await key('body', '1');
    expect(tab()).toBe('chat');
    // a digit typed in the message box is only a digit
    await key('[name=message]', '2');
    expect(tab()).toBe('chat');
    // \ and d are no longer the drawer's
    await key('body', 'd');
    expect(tab()).toBe('chat');
    const commenting = must('[data-part=comment-toggle]').getAttribute('aria-pressed');
    await key('body', 'c');
    expect(must('[data-part=comment-toggle]').getAttribute('aria-pressed')).not.toBe(commenting);
    await key('body', 'c');
    await key('body', ']');
    await until(() => settings().railWidth === 380, 'wider by 40');
    await key('body', '[');
    await until(() => settings().railWidth === 340, 'back');
    await key('body', 'Escape');
    await until(() => !drawer(), 'closed by Esc');
    await key('body', '1');
    await until(() => drawer(), 'open again');
  });

  test('h, or a click on the agent’s tab, folds the composer away to a handle; the handle, h or m bring it back; it is saved', async () => {
    const folded = () => $('[data-part=dock]')?.hasAttribute('data-folded') ?? false;
    expect(folded()).toBe(false);
    expect($('[data-part=dock-sheet]')).toBeNull();
    await key('body', 'h');
    await until(folded, 'folded by h');
    // only the handle is left: no tab, no composer
    expect($('[data-part=composer]')).toBeNull();
    expect($('[data-part=status]')).toBeNull();
    expect(must('[data-part=dock-sheet]').getAttribute('aria-label')).toBe('Show the composer');
    await until(() => settings().dockFolded === true, 'saved');
    await click('[data-part=dock-sheet]');
    await until(() => !folded() && Boolean($('[data-part=composer]')), 'unfolded by the handle');
    await click('[data-part=status]');
    await until(folded, 'folded by the tab');
    await key('body', 'h');
    await until(() => !folded(), 'unfolded by h');
    await key('body', 'h');
    await until(folded, 'folded again');
    await key('body', 'm');
    await until(() => !folded(), 'unfolded by m');
    await until(() => settings().dockFolded === false, 'saved unfolded');
  });

  test('Esc lets go of the button clicked last, so it isn’t ringed; inside a menu the menu keeps its own Esc', async () => {
    const comment = must('[data-part=comment-toggle]');
    comment.focus();
    expect(document.activeElement).toBe(comment);
    await key('body', 'Escape');
    expect(document.activeElement).not.toBe(comment);
    await click('[data-part=comment-toggle]');

    const item = must('#show-keys');
    item.closest<HTMLElement>('[popover]')!.showPopover?.();
    item.focus();
    await key('body', 'Escape');
    expect(document.activeElement).toBe(item);
    item.closest<HTMLElement>('[popover]')!.hidePopover?.();
  });

  test('tooltips only where the look doesn’t say: Chat and Decisions have theirs, Comment and the menu’s switches none', async () => {
    const chat = must('[data-part=drawer-toggle][data-side=chat]');
    expect(chat.dataset.tip).toBe('Chat');
    expect(chat.dataset.tipKey).toBe('1');
    expect(must('[data-part=drawer-toggle][data-side=decisions]').dataset.tipKey).toBe('2');
    expect(must('[data-part=comment-toggle]').hasAttribute('data-tip')).toBe(false);
  });

  test('a key pressed in the plan comes up from its SDK; ? lists them all', async () => {
    await fromSdk({ type: 'key', key: '2', mod: false });
    expect(drawer()?.dataset.tab).toBe('decisions');
    await fromSdk({ type: 'key', key: '1', mod: false });
    expect(drawer()?.dataset.tab).toBe('chat');
    await key('body', '?');
    await until(() => $$('[data-part=key-row]').length > 5, 'the keys');
    await click('[data-part=keys-close]');
    await until(() => $$('[data-part=key-row]').length === 0, 'the keys closed');
  });
});

describe('UI size', () => {
  test('the ⋯ menu zooms the whole page in lens’s steps, and it is saved', async () => {
    await click('[data-part=zoom-in]');
    await until(() => settings().uiZoom === 110, 'the size saved');
    expect(document.documentElement.style.getPropertyValue('zoom')).toBe('1.1');
    expect(text('[data-part=zoom-reset]')).toBe('110%');
    await click('[data-part=zoom-reset]');
    await until(() => settings().uiZoom === 100, 'back to 100%');
    expect(document.documentElement.style.getPropertyValue('zoom')).toBe('');
  });
});

describe('Live mocks', () => {
  test('the ⋯ menu toggles it in place, and it is saved', async () => {
    const item = must('#live-mocks');
    expect(item.getAttribute('aria-checked')).toBe('false');
    expect(item.querySelector('[data-part="switch-track"]')).not.toBeNull();
    await click('#live-mocks');
    await until(() => settings().liveMocks === true, 'the toggle saved');
    expect(must('#live-mocks').getAttribute('aria-checked')).toBe('true');
    await click('#live-mocks');
    await until(() => settings().liveMocks === false, 'off again');
  });
});

describe('Check for updates', () => {
  test('the ⋯ menu toggles it, on by default; with no newer release there is no dot or item', async () => {
    expect(must('#update-check').getAttribute('aria-checked')).toBe('true');
    expect($('#update-dot')).toBeNull();
    expect($('#update-release')).toBeNull();
    await click('#update-check');
    await until(() => settings().updateCheck === false, 'off saved');
    await click('#update-check');
    await until(() => settings().updateCheck === true, 'on again');
  });
});

describe('the plan menu', () => {
  test('lists the other plans, finished ones under Done, and opens one', async () => {
    writeFileSync(join(planner.root, '.floorplan/other.html'), '<html><body><main>other</main></body></html>');
    await until(() => $('#plan-other'), 'the other plan');
    // the plan on screen has painted: it's what stays behind while the other one loads
    await fromSdk({ type: 'painted' });
    expect(must('[role=group][aria-label=Plans]').textContent).toContain('other');
    await click('#plan-other');
    await until(
      () => $('[data-part=frame]')?.getAttribute('src') === '/plan/other.html?rev=1&assets=0',
      'the other plan',
    );
    // no flicker: the old plan stays, as it was, until the new one has painted, and the drawer never goes
    expect($('[data-part=empty]')).toBeNull();
    expect(drawer()).not.toBeNull();
    const behind = must('[data-part=frame-behind]');
    expect(behind.getAttribute('src')).toMatch(/^\/plan\/sample\.html\?rev=\d+&assets=\d+$/);
    // a quick swap shows nothing in between: no dim, no loading line
    expect(behind.className).not.toContain('opacity-45');
    expect($('[data-part=loading]')).toBeNull();
    await fromSdk({ type: 'ready', decisions: [], answers: {} });
    expect(must('[data-part=frame]').className).toContain('opacity-0');
    // a slow one (past 250 ms) dims the old plan and shows the line
    await until(() => $('[data-part=loading]'), 'the loading line once slow');
    expect(must('[data-part=frame-behind]').className).toContain('opacity-45');
    await fromSdk({ type: 'painted' });
    await until(() => !$('[data-part=frame-behind]'), 'the old plan gone');
    expect($('[data-part=loading]')).toBeNull();
    expect(must('[data-part=frame]').className).not.toContain('opacity-0');
    expect(location.search).toBe('?plan=other');
    expect(document.title).toBe('other · floorplan');
  });
});
