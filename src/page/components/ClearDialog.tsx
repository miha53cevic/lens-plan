// ⋯ → Clear saved data…: what floorplan keeps, one row per kind (cli/clear.ts), as lens's dialog.
// Nothing goes until it's ticked and Clear is pressed.
import { Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../ui/Button.tsx';
import { Choice } from '../../ui/Choice.tsx';
import { Segmented } from '../../ui/Segmented.tsx';
import type { ClearKindInfo, ClearScope } from '../../shared/types.ts';
import { clearData, closeClear } from '../actions.ts';
import { usePlanner } from '../store.ts';
import { DIALOG } from '../../ui/dialog.ts';

const SCOPE_LABELS: Record<ClearScope, string> = { this: 'This plan', all: 'All' };

const countText = (unit: [string, string], count: number): string =>
  count === 1 ? `1 ${unit[0]}` : `${count} ${unit[1]}`;

/** The first scope with something in it, else the first one */
function firstScope(plans: ClearKindInfo['plans']): ClearScope {
  const scopes = Object.keys(plans) as ClearScope[];
  return scopes.find((scope) => (plans[scope]?.count ?? 0) > 0) ?? scopes[0] ?? 'all';
}

export function ClearDialog() {
  const info = usePlanner((state) => state.clearInfo);
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (info && !dialog.open) dialog.showModal?.();
    if (!info && dialog.open) dialog.close();
  }, [info]);

  return (
    <dialog
      ref={ref}
      data-part='clear'
      open={info !== null && !ref.current?.showModal ? true : undefined}
      onClose={closeClear}
      className={`${DIALOG} w-[min(440px,calc(var(--screen-w)-32px))] overflow-y-auto`}
    >
      {/* a fresh pick on every opening: nothing stays ticked from the last one */}
      {info && <Picker key={info.opened} kinds={info.kinds} />}
    </dialog>
  );
}

function Picker({ kinds }: { kinds: ClearKindInfo[] }) {
  const busy = usePlanner((state) => state.busy);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [scopes, setScopes] = useState<Record<string, ClearScope>>(() =>
    Object.fromEntries(kinds.map((kind) => [kind.id, firstScope(kind.plans)])),
  );
  const toggle = (id: string, on: boolean) => {
    const next = new Set(checked);
    if (on) next.add(id);
    else next.delete(id);
    setChecked(next);
  };
  const picked = kinds.filter((kind) => checked.has(kind.id) && (kind.plans[scopes[kind.id]!]?.count ?? 0) > 0);
  const gone = picked.flatMap((kind) => kind.plans[scopes[kind.id]!]?.paths ?? []);

  return (
    <form method='dialog' className='flex flex-col gap-3 p-5' onSubmit={(event) => event.preventDefault()}>
      <h2 className='m-0 text-lg'>Clear saved data</h2>
      <div className='flex flex-col gap-1' role='group' aria-label='What to clear'>
        {kinds.map((kind) => {
          const scope = scopes[kind.id]!;
          const offered = Object.keys(kind.plans) as ClearScope[];
          const empty = offered.every((option) => (kind.plans[option]?.count ?? 0) === 0);
          return (
            <div key={kind.id} className='flex flex-col gap-1'>
              <Choice
                type='checkbox'
                id={`clear-${kind.id}`}
                data-kind={kind.id}
                checked={checked.has(kind.id)}
                disabled={empty}
                onChange={(on) => toggle(kind.id, on)}
                label={kind.label}
                hint={empty ? 'nothing saved' : countText(kind.unit, kind.plans[scope]?.count ?? 0)}
                meta={
                  offered.length > 1 && !empty ? (
                    <Segmented
                      id={`clear-scope-${kind.id}`}
                      label={`${kind.label}: which`}
                      value={scope}
                      onChange={(option) => setScopes({ ...scopes, [kind.id]: option })}
                      options={offered.map((option) => ({
                        value: option,
                        label: `${SCOPE_LABELS[option]} · ${kind.plans[option]?.count ?? 0}`,
                      }))}
                    />
                  ) : undefined
                }
              />
              {checked.has(kind.id) && kind.warning && (
                <span data-part='clear-warning' className='px-3 text-sm text-danger'>
                  {kind.warning}
                </span>
              )}
            </div>
          );
        })}
      </div>
      {gone.length > 0 && (
        <div data-part='clear-gone' className='flex flex-col gap-1 rounded-md border border-line p-3'>
          <span className='text-xs font-semibold'>Goes</span>
          <ul className='m-0 pl-4 text-sm text-muted [overflow-wrap:anywhere]'>
            {gone.map((path) => (
              <li key={path}>
                <code>{path}</code>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className='flex items-center justify-end gap-2'>
        <span className='min-w-0 flex-1 text-sm text-muted'>Settings and open plans stay.</span>
        <Button data-part='clear-cancel' onClick={closeClear}>
          Cancel
        </Button>
        <Button
          data-part='clear-confirm'
          variant='danger'
          disabled={gone.length === 0 || busy}
          onClick={() => void clearData(Object.fromEntries(picked.map((kind) => [kind.id, scopes[kind.id]!])))}
        >
          <Trash2 size={14} />
          Clear
        </Button>
      </div>
    </form>
  );
}
