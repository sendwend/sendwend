import type { ComponentProps } from 'react';
import { cn } from '../../utils/cn';

/** Ported from Sendwend's design system. */
export type Size = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

interface Props extends Omit<ComponentProps<'input'>, 'size'> {
  size?: Size;
  htmlSize?: number;
  className?: string;
}

const SIZE_STYLE: Record<Size, string> = {
  xs: 'h-7 px-2 text-xs rounded-md focus-visible:ring-3',
  sm: 'h-9 px-2 text-sm rounded-lg focus-visible:ring-3',
  md: 'h-10 px-3 text-sm rounded-xl focus-visible:ring-3',
  lg: 'h-12 px-4 text-md rounded-xl focus-visible:ring-3',
  xl: 'h-14 px-4 text-lg rounded-2xl focus-visible:ring-3',
};

export function Input({ size = 'md', type = 'text', htmlSize, className, ...props }: Props) {
  return (
    <input
      {...props}
      type={type}
      size={htmlSize}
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
