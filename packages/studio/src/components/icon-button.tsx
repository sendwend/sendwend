import { X } from 'lucide-react';
import type { ComponentProps } from 'react';
import { cn } from '../utils/cn';
import { superellipse } from './corner-shape';

const SIZE = { sm: 'size-6 rounded-md', md: 'size-7 rounded-lg', lg: 'size-8 rounded-lg' } as const;

/** A bare icon button: muted until hovered, named by `label` for screen readers and on hover. */
export function IconButton({
  label,
  size = 'md',
  className,
  ...props
}: Omit<ComponentProps<'button'>, 'type' | 'aria-label'> & {
  label: string;
  size?: keyof typeof SIZE;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn(
        'flex shrink-0 items-center justify-center text-muted transition-colors hover:bg-hover hover:text-primary',
        SIZE[size],
        className
      )}
      style={superellipse}
      {...props}
    />
  );
}

/** The ✕ that closes a panel or drawer. */
export function CloseButton({
  label,
  size,
  onClick,
}: {
  label: string;
  size?: keyof typeof SIZE;
  onClick: () => void;
}) {
  return (
    <IconButton label={label} {...(size === undefined ? {} : { size })} onClick={onClick}>
      <X className="size-4" strokeWidth={2} aria-hidden />
    </IconButton>
  );
}
