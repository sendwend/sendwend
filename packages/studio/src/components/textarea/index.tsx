import type { ComponentProps } from 'react';
import { cn } from '../../utils/cn';

/** Ported from Sendwend's design system. */
export type Size = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

interface Props extends Omit<ComponentProps<'textarea'>, 'size'> {
  size?: Size;
  className?: string;
}

const SIZE_STYLE: Record<Size, string> = {
  xs: 'px-2 py-[5px] text-xs rounded-md focus-visible:ring-3',
  sm: 'px-2 py-[7px] text-sm rounded-lg focus-visible:ring-3',
  md: 'px-3 py-[9px] text-sm rounded-xl focus-visible:ring-3',
  lg: 'px-4 py-[11px] text-md rounded-xl focus-visible:ring-3',
  xl: 'px-4 py-[13px] text-lg rounded-2xl focus-visible:ring-3',
};

export function Textarea({ size = 'md', className, ...props }: Props) {
  return (
    <textarea
      {...props}
      className={cn(
        'transition-colors duration-100 focus:outline-none',
        'border border-transparent bg-textfield placeholder-placeholder shadow-xs ring-1 ring-edge hover:ring-edge-strong focus-visible:border-accent-text',
        'focus-visible:ring-accent-badge',
        SIZE_STYLE[size],
        className
      )}
    />
  );
}
