import { useLayoutEffect, useRef, type ComponentProps } from 'react';
import { cn } from './cn.ts';

interface TextAreaProps extends ComponentProps<'textarea'> {
  /** No border or padding of its own: it sits in a box that has them (the dock's composer) */
  bare?: boolean;
}

/**
 * Text of more than one line to type (a message to the agent). It starts at its `rows` and grows with
 * what's typed, up to about 8 lines (40% of the window at most), then scrolls.
 */
export function TextArea({ bare, className, value, ...props }: TextAreaProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // as tall as its text: measured from nothing, so it shrinks too (after a send empties it)
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.style.height = 'auto';
    // not laid out yet (in a dialog that opens after it mounts): its rows hold until the next measure
    if (!element.checkVisibility()) return;
    const border = element.offsetHeight - element.clientHeight;
    element.style.height = element.scrollHeight + border + 'px';
  }, [value]);
  return (
    <textarea
      {...props}
      ref={ref}
      value={value}
      data-part='textarea'
      className={cn(
        'max-h-[min(40vh,calc(8lh+16px))] min-h-0 w-full resize-none leading-[1.45] text-text placeholder:text-faint focus:outline-none',
        bare
          ? 'border-0 bg-transparent p-0'
          : 'rounded-md border border-line-strong bg-surface px-3 py-2 [transition:border-color_var(--motion)] focus:border-field-focus disabled:opacity-60',
        className,
      )}
    />
  );
}
