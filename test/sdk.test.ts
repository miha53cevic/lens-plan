// The SDK's reading of a plan, in happy-dom. Importing it outside a frame starts nothing.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { changedBlocks } from '../src/shared/blocks.ts';
import { FIXTURE } from './helpers.ts';

type Sdk = typeof import('../src/page/sdk.ts');
let sdk: Sdk;

beforeAll(async () => {
  GlobalRegistrator.register();
  sdk = await import('../src/page/sdk.ts');
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

function load(html: string): void {
  document.documentElement.innerHTML = new DOMParser().parseFromString(html, 'text/html').documentElement.innerHTML;
}

describe('decisions', () => {
  test('reads each kind with its title and option labels (without descriptions or badges)', () => {
    load(readFileSync(FIXTURE, 'utf8'));
    document.querySelector('main')!.insertAdjacentHTML(
      'beforeend',
      `<fieldset data-decision="extras" data-title="Extras">
         <label><input type="checkbox" value="a" checked> Alpha</label>
         <label><input type="checkbox" value="b"> Beta</label>
       </fieldset>
       <fieldset data-decision="notes"><legend>Notes</legend><textarea></textarea></fieldset>
       <fieldset data-decision="empty"><legend>Nothing to answer</legend></fieldset>`,
    );
    const decisions = sdk.readDecisions();
    expect(decisions).toEqual([
      {
        id: 'storage',
        title: 'Where do plans live?',
        kind: 'choice',
        options: [
          { value: 'local', label: '.floorplan/', hint: 'Ignored by git.' },
          { value: 'docs', label: 'docs/plans/' },
        ],
      },
      {
        id: 'extras',
        title: 'Extras',
        kind: 'multi',
        options: [
          { value: 'a', label: 'Alpha' },
          { value: 'b', label: 'Beta' },
        ],
      },
      { id: 'notes', title: 'Notes', kind: 'text', options: [] },
    ]);
    expect(sdk.readAnswers(decisions)).toEqual({ storage: 'local', extras: ['a'] });

    sdk.applyAnswers(decisions, { storage: 'docs', extras: ['a', 'b'], notes: 'Keep it small.' });
    expect(sdk.readAnswers(decisions)).toEqual({ storage: 'docs', extras: ['a', 'b'], notes: 'Keep it small.' });
  });
});

describe('recommendations', () => {
  test('data-required marks a decision required; the others are not', () => {
    load(readFileSync(FIXTURE, 'utf8'));
    document.querySelector('[data-decision=storage]')!.setAttribute('data-required', '');
    document
      .querySelector('main')!
      .insertAdjacentHTML(
        'beforeend',
        '<fieldset data-decision="notes" data-required><legend>Notes</legend><textarea></textarea></fieldset>',
      );
    const decisions = sdk.readDecisions();
    expect(decisions.find((decision) => decision.id === 'storage')?.required).toBe(true);
    expect(decisions.find((decision) => decision.id === 'notes')?.required).toBe(true);
    expect(decisions.filter((decision) => decision.required)).toHaveLength(2);
  });

  test('a pre-checked option is unchecked and marked; free text keeps what the plan wrote', () => {
    load(readFileSync(FIXTURE, 'utf8'));
    document.querySelector('main')!.insertAdjacentHTML(
      'beforeend',
      `<fieldset data-decision="extras"><legend>Extras</legend>
         <label><input type="checkbox" value="a" checked> Alpha</label>
         <label><input type="checkbox" value="b" checked> Beta</label>
         <label><input type="checkbox" value="c"> Gamma</label>
       </fieldset>
       <fieldset data-decision="notes"><legend>Notes</legend><textarea>Draft</textarea></fieldset>`,
    );
    const decisions = sdk.readDecisions();
    expect(sdk.readAnswers(decisions)).toEqual({ storage: 'local', extras: ['a', 'b'], notes: 'Draft' });
    sdk.markRecommended(decisions);
    expect(sdk.readAnswers(decisions)).toEqual({ extras: [], notes: 'Draft' });
    const marked = [...document.querySelectorAll('[data-lp-recommended] input')].map(
      (input) => (input as HTMLInputElement).value,
    );
    expect(marked).toEqual(['local', 'a', 'b']);
  });

  test('an answer cleared in the rail empties the plan’s inputs only when asked to', () => {
    load(readFileSync(FIXTURE, 'utf8'));
    const decisions = sdk.readDecisions();
    sdk.applyAnswers(decisions, { storage: 'docs' });
    sdk.applyAnswers(decisions, {});
    expect(sdk.readAnswers(decisions)).toEqual({ storage: 'docs' });
    sdk.applyAnswers(decisions, {}, true);
    expect(sdk.readAnswers(decisions)).toEqual({});
  });
});

describe('where a comment points', () => {
  test('a selector by the nearest id, and a label by the nearest heading', () => {
    load(readFileSync(FIXTURE, 'utf8'));
    const paragraph = document.querySelector('#goal p')!;
    expect(sdk.selectorFor(paragraph)).toBe('#goal > p');
    expect(document.querySelector(sdk.selectorFor(paragraph))).toBe(paragraph);
    expect(sdk.labelFor(paragraph)).toBe('Goal › Make the thing faster.');
    expect(sdk.labelFor(document.querySelector('#goal h2')!)).toBe('Goal');

    load('<html><body><div><p>one</p><p>two</p></div></body></html>');
    const second = document.querySelectorAll('p')[1]!;
    expect(document.querySelector(sdk.selectorFor(second))).toBe(second);
  });
});

describe('changed since the previous revision', () => {
  const parse = (html: string): Document => new DOMParser().parseFromString(html, 'text/html');
  const before = `<main><section id="a"><h2>A</h2><p>one</p><p>two</p></section>
    <section><h2>B</h2><p>three</p></section></main>`;

  test('an inserted paragraph is the only mark; the ones after it are found by their text', () => {
    const now = parse(before.replace('<p>one</p>', '<p>one</p><p>new</p>'));
    const read = sdk.readBlocks(now);
    const marked = changedBlocks(read.blocks, sdk.readBlocks(parse(before)).blocks).map(
      (at) => read.elements[at]!.textContent,
    );
    expect(marked).toEqual(['new']);
  });

  test('an edited paragraph in a section found by its heading', () => {
    const now = parse(before.replace('three', 'three, edited'));
    const read = sdk.readBlocks(now);
    const marked = changedBlocks(read.blocks, sdk.readBlocks(parse(before)).blocks).map(
      (at) => read.elements[at]!.textContent,
    );
    expect(marked).toEqual(['three, edited']);
  });

  test('marks the changed blocks in document order, once each, for the stepper', () => {
    const current = before.replace('<p>one</p>', '<p>one, edited</p>').replace('three', 'three, edited');
    load(current);
    const marked = sdk.markChanged(before, current);
    expect(marked.map((element) => element.textContent)).toEqual(['one, edited', 'three, edited']);
    expect(document.querySelectorAll('.__lp-changed').length).toBe(2);
  });

  test('what a script mounts is never marked; a change in a mock marks the mock once', () => {
    const file = `<main><section id="m"><h2>Mock</h2><div class="app-mock"><ul><li>a</li><li>b</li></ul></div></section></main>`;
    const edited = file.replace('<li>a</li><li>b</li>', '<li>a2</li><li>b2</li>');
    load(file);
    // mounted by a plan's script: in neither file
    document.querySelector('.app-mock')!.insertAdjacentHTML('beforeend', '<header><p>top bar</p><svg></svg></header>');
    expect(sdk.markChanged(file, file)).toEqual([]);
    load(edited);
    const marked = sdk.markChanged(file, edited);
    expect(marked).toEqual([document.querySelector('.app-mock')!]);
  });
});

describe('stepping to a block', () => {
  test('flash() scrolls its top to just below the frame’s top, and rings it', () => {
    load('<main><p id="x">x</p></main>');
    const element = document.getElementById('x')!;
    element.getBoundingClientRect = () => ({ top: 500 }) as DOMRect;
    const calls: ScrollToOptions[] = [];
    const scrollTo = window.scrollTo;
    window.scrollTo = ((options: ScrollToOptions) => calls.push(options)) as typeof window.scrollTo;
    try {
      sdk.flash(element);
    } finally {
      window.scrollTo = scrollTo;
    }
    expect(calls).toEqual([{ top: window.scrollY + 500 - sdk.FLASH_GAP, behavior: 'smooth' }]);
    expect(element.classList.contains('__lp-flash')).toBe(true);
  });
});

describe('the reader’s theme', () => {
  const light = { name: 'github-light', bg: '#fff', fg: '#24292e', accent: '#6f42c1', chrome: null };

  test('a plan on planner.css wears it', () => {
    load('<html><head><link rel="stylesheet" href="planner.css"></head><body><main>x</main></body></html>');
    sdk.paintTheme(light);
    expect(document.documentElement.dataset.appearance).toBe('light');
    expect(document.documentElement.style.getPropertyValue('--code-bg')).toBe('#fff');
  });

  test('a plan with its own styles keeps them', () => {
    document.documentElement.removeAttribute('data-appearance');
    document.documentElement.removeAttribute('style');
    load('<html><head><style>body{}</style></head><body><main>x</main></body></html>');
    sdk.paintTheme(light);
    expect(document.documentElement.dataset.appearance).toBeUndefined();
  });
});

describe('visual options', () => {
  test('a press on the card focuses its hidden radio without scrolling the page to it', () => {
    load(readFileSync(FIXTURE, 'utf8'));
    document.querySelector('main')!.insertAdjacentHTML(
      'beforeend',
      `<fieldset data-decision="look"><legend>Which look?</legend>
         <label><input type="radio" name="look" value="a"><figure><div id="pic">A</div></figure><span>A</span></label>
       </fieldset>`,
    );
    const input = document.querySelector<HTMLInputElement>('[name=look]')!;
    const calls: (FocusOptions | undefined)[] = [];
    input.focus = (options?: FocusOptions) => void calls.push(options);
    const press = new PointerEvent('pointerdown', { bubbles: true, cancelable: true });
    document.getElementById('pic')!.addEventListener('pointerdown', sdk.focusCard, { once: true });
    document.getElementById('pic')!.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    expect(calls).toEqual([{ preventScroll: true }]);
  });
});

describe('the queued comments’ pins', () => {
  const pin = (id: string, n: number, selector = '#goal') => ({
    id,
    n,
    selector,
    label: 'Goal',
    text: `Comment ${id}`,
  });
  const posted: unknown[] = [];
  const listen = (event: MessageEvent) => void posted.push(event.data);

  test('one per comment beside its block, numbered; the one being edited is ringed; none for a block not there', () => {
    load(readFileSync(FIXTURE, 'utf8'));
    sdk.drawPins([pin('a', 1), pin('b', 2), pin('c', 3, '#nowhere')], 'b');
    const pins = [...document.querySelectorAll<HTMLElement>('.__lp-pin')];
    expect(pins.map((box) => box.querySelector('button')!.textContent)).toEqual(['1', '2', '3']);
    expect(pins.map((box) => box.classList.contains('__lp-editing'))).toEqual([false, true, false]);
    expect(pins[2]!.hidden).toBe(true);
    // folded: the cards are shut until asked for
    expect(pins.some((box) => box.classList.contains('__lp-open'))).toBe(false);
    expect(pins[0]!.querySelector('.__lp-pin-text')!.textContent).toBe('Comment a');
  });

  test('focus shows the card, read-only; a click opens the comment in the page’s composer', async () => {
    window.addEventListener('message', listen);
    const box = document.querySelector<HTMLElement>('.__lp-pin')!;
    const badge = box.querySelector<HTMLButtonElement>('.__lp-pin-badge')!;
    badge.dispatchEvent(new FocusEvent('focus'));
    expect(box.classList.contains('__lp-open')).toBe(true);
    expect(box.querySelector('.__lp-pin-head')!.textContent).toBe('On “Goal” · click to edit');
    expect(box.querySelector('.__lp-pin-card button')).toBeNull();
    badge.click();
    expect(box.classList.contains('__lp-open')).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    window.removeEventListener('message', listen);
    // (earlier tests' marks post too: only the pins' messages count here)
    expect(posted.filter((message) => String((message as { type: string }).type).startsWith('comment-'))).toEqual([
      { type: 'comment-edit', id: 'a' },
    ]);
  });

  test('the pins wear the reader’s theme, on any plan', () => {
    sdk.paintTheme({ fg: '#24292e', bg: '#ffffff', accent: '#6f42c1' } as Parameters<typeof sdk.paintTheme>[0]);
    sdk.drawPins([pin('a', 1)], null);
    const layer = document.querySelector<HTMLElement>('.__lp-pins')!;
    expect(layer.style.getPropertyValue('--lp-accent')).toBe('#6f42c1');
    expect(layer.style.getPropertyValue('--lp-on-accent')).toBe('#ffffff');
  });

  test('no comments, no pins', () => {
    sdk.drawPins([], null);
    expect(document.querySelector('.__lp-pins')).toBeNull();
  });
});

describe('keys', () => {
  test('⌘↵ and ⌘. go up to the page from anywhere in the plan, a text field included; plain keys not from a field', () => {
    const sent: unknown[] = [];
    const real = window.postMessage;
    window.postMessage = ((message: unknown) => sent.push(message)) as typeof window.postMessage;
    try {
      load('<main><textarea></textarea></main>');
      const field = document.querySelector('textarea')!;
      const press = (init: KeyboardEventInit, target: EventTarget = field) => {
        const event = new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true });
        Object.defineProperty(event, 'target', { value: target });
        sdk.onKey(event);
        return event.defaultPrevented;
      };
      expect(press({ key: '.', metaKey: true })).toBe(true);
      expect(press({ key: 'Enter', ctrlKey: true })).toBe(true);
      expect(press({ key: '.', metaKey: true, shiftKey: true })).toBe(false);
      expect(press({ key: 'v' })).toBe(false);
      expect(sent).toEqual([
        { type: 'key', key: '.', mod: true },
        { type: 'key', key: 'Enter', mod: true },
      ]);
    } finally {
      window.postMessage = real;
    }
  });
});
