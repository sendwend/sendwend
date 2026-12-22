import type { ComponentProps, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { superellipse } from '../corner-shape';

/** Small pieces every channel's send form is built from. */

export function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-xs font-medium text-secondary">
        {label}
      </label>
      {children}
    </div>
  );
}

/** What the send does, or what it still needs. */
export function Note({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="rounded-lg bg-hover p-2.5 text-xs text-secondary" style={superellipse}>
      {title !== undefined && <p className="font-medium text-primary">{title}</p>}
      {children}
    </div>
  );
}

/** Names of variables or config entries, as they are written. */
export function Names({ names }: { names: readonly string[] }) {
  return (
    <ul className="mt-1 flex flex-col gap-0.5">
      {names.map((name) => (
        <li key={name}>
          <code className="font-mono text-[11px] wrap-anywhere">{name}</code>
        </li>
      ))}
    </ul>
  );
}

export function Loading({ error, text }: { error: Error | null; text?: string }) {
  const { t } = useTranslation();
  return error === null ? (
    <p className="text-xs text-muted">{text ?? t('emails.testSend.checking')}</p>
  ) : (
    <p role="alert" className="text-xs text-red-600 dark:text-red-400">
      {error.message}
    </p>
  );
}

/** The other way to say where a test goes, under the one shown. */
export function TextButton(props: Omit<ComponentProps<'button'>, 'type' | 'className'>) {
  return (
    <button
      type="button"
      className="self-start rounded-sm text-xs text-secondary underline decoration-edge-strong underline-offset-4 outline-none hover:text-primary focus-visible:ring-3 focus-visible:ring-black/20 disabled:pointer-events-none disabled:opacity-50 dark:focus-visible:ring-white/30"
      {...props}
    />
  );
}
