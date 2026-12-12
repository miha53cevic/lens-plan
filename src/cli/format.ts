// What `listen` prints for the agent. The first line names the kind, so the plan-only rule is the
// planner's and not something the agent has to remember.
import type { Delivery } from '../shared/types.ts';
import { answerLabel } from '../shared/answers.ts';

/** What `reply` prints when the user ended the plan: the reply wasn't posted. */
export const REPLY_ENDED =
  'ENDED — the user ended this plan, so the reply was not posted. Tell them in the chat instead, and stop listening.';

/** What `reply` prints when no tab shows the plan: posted, but the user won't see it there. */
export const replyUnseen = (name: string): string =>
  [
    "NOT SEEN — replied, but no tab shows this plan, so the user won't see it there. Tell them in the chat instead;",
    `if they want to carry on in the planner, \`floorplan open ${name} --listen\` reopens it.`,
  ].join('\n');

/** What `listen` prints on a closed plan: nothing more will come. The first line is a kind the guide names. */
export const listenClosed = (status: string, name: string): string =>
  `ENDED — this plan is ${status} and closed, so nothing more will be sent. Stop listening; \`floorplan open ${name}\` reopens it if the user asks.`;

/** What `listen` prints when a newer listen took the plan over. */
export const SUPERSEDED =
  'STOPPED — another listen took over this plan, and it gets what the user sends. Stop this one; nothing sent was lost.';

/** What `open` adds when reopening threw away a Build it no agent collected. */
export const DROPPED_BUILD =
  'The user had pressed Build it, but no agent collected it; reopening dropped it. Tell them in the chat: they can press Build it again.';

const HEADS: Record<Delivery['kind'], string> = {
  feedback:
    'FEEDBACK — update the plan only. Do not build, edit project code, install anything or commit because of this.',
  build:
    'BUILD — the user pressed Build it: implement the plan as it stands, with the decisions below. This is the go-ahead to change project code.',
  end: 'ENDED — the user closed this plan. Stop listening; do not reopen it unless they ask.',
};

/** Beside a message or comment that came partly from voice: the guide says to read it for its meaning */
export const DICTATED = '(dictated: may contain mishearings)';

const quote = (text: string): string => text.replace(/\s+/g, ' ').trim();

function indent(text: string, by: string): string {
  return text
    .trim()
    .split('\n')
    .map((line) => by + line)
    .join('\n');
}

/**
 * Several sends waiting at once (the agent wasn't listening) read as one: the latest kind and
 * answers, every comment, every message. So the first line is always what the user did last.
 */
export function mergeDeliveries(deliveries: Delivery[]): Delivery {
  const last = deliveries[deliveries.length - 1];
  if (!last) throw new Error('no deliveries to merge');
  return {
    ...last,
    comments: deliveries.flatMap((delivery) => delivery.comments),
    message: deliveries
      .map((delivery) => delivery.message.trim())
      .filter(Boolean)
      .join('\n\n'),
    ...(deliveries.some((delivery) => delivery.dictated && delivery.message.trim()) && { dictated: true as const }),
  };
}

/** What follows a send when the user flipped Live mocks after the agent loaded the guide. */
export function liveMocksNote(liveMocks: boolean, passages: string): string {
  const state = liveMocks ? 'on' : 'off';
  return [
    `## Live mocks is now ${state}`,
    `The user switched Live mocks ${state} in the planner. For mocks from here on, these replace the`,
    "guide's mocks passages you were given:",
    '',
    passages.trim(),
  ].join('\n');
}

/** `note`: a section of its own before "Next:" (liveMocksNote). */
export function formatDelivery(delivery: Delivery, name: string, file: string, note?: string): string {
  const out: string[] = [HEADS[delivery.kind], `plan: ${file} (revision ${delivery.revision})`];

  if (delivery.decisions.length) {
    out.push('', '## Decisions');
    for (const decision of delivery.decisions) {
      const answer = answerLabel(decision, delivery.answers[decision.id]);
      const recommended = answerLabel(decision, delivery.defaults?.[decision.id]);
      // a default is the plan's recommendation, never the reader's choice; only Build it acts on it
      const shown =
        answer ??
        (!recommended
          ? 'not answered'
          : delivery.kind === 'build'
            ? `not answered; build the plan's recommendation: ${recommended}`
            : `not answered (the plan recommends: ${recommended})`);
      out.push(`- ${decision.title} (${decision.id}${decision.required ? ', required' : ''}): ${shown}`);
    }
  }

  if (delivery.comments.length) {
    out.push('', '## Comments');
    delivery.comments.forEach((comment, index) => {
      const where = comment.target.selector ? ` (\`${comment.target.selector}\`)` : '';
      const quoted = comment.target.quote ? `, quoting “${quote(comment.target.quote)}”` : '';
      const said = comment.dictated ? ` ${DICTATED}` : '';
      out.push(
        `${index + 1}. On “${quote(comment.target.label)}”${where}${quoted}${said}:`,
        indent(comment.text, '   '),
      );
    });
  }

  if (delivery.message)
    out.push('', delivery.dictated ? `## Message ${DICTATED}` : '## Message', delivery.message.trim());
  if (note) out.push('', note);

  out.push('');
  if (delivery.kind === 'feedback') {
    out.push(
      `Next: apply this to ${file} (the plan only), then run`,
      `  floorplan reply ${name} "<what you changed, in a sentence or two>" --listen`,
    );
  } else if (delivery.kind === 'build') {
    out.push(
      'Next: implement it. When you are done, tell the user in the chat, and run',
      `  floorplan reply ${name} "<what you built>"`,
      'If the user ended the plan meanwhile, reply prints ENDED and posts nothing: the chat is enough.',
    );
  } else {
    out.push('Next: stop. Nothing to do in the plan.');
  }
  return out.join('\n');
}
