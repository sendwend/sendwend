import {
  FloatingFocusManager,
  FloatingPortal,
  type ReferenceType,
  autoUpdate,
  flip,
  offset,
  shift,
  useClick,
  useDismiss,
  useFloating,
  useInteractions,
  useRole,
} from '@floating-ui/react';
import { type UseMutationResult, useMutation, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle, Send } from 'lucide-react';
import {
  type CSSProperties,
  type HTMLProps,
  type ReactNode,
  type Ref,
  useEffect,
  useRef,
} from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { StudioRequestError } from '../../utils/studio-client';
import { Button } from '../button';
import { superellipse } from '../corner-shape';

/**
 * The send form a template's Send test opens, and the two places it opens: a popover over the
 * template's page, or in place of the button in a test run's step. The form is one; only the
 * shell around it differs, so the step's form carries none of the popover's closing rules.
 */

/** One send of an open popover: its failure shown in place, or as a toast once closed. */
export function useTestSend<T>({
  open,
  setOpen,
  send,
  onSent,
  stale,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
  send: () => Promise<T>;
  onSent: (result: T) => void;
  /** The queries to read again when what the page showed no longer holds. */
  stale: readonly (readonly string[])[];
}) {
  const queryClient = useQueryClient();
  /* Whether the popover is there to show a failure; false once this template's page is left. */
  const shown = useRef(false);
  useEffect(() => {
    shown.current = open;
    return () => {
      shown.current = false;
    };
  }, [open]);

  return useMutation({
    /* The popover shows the reason beside the button; a toast only when it is closed. */
    meta: { inlineError: true },
    mutationFn: send,
    onSuccess: (result) => {
      setOpen(false);
      onSent(result);
    },
    onError: (failure) => {
      if (!shown.current) toast.error(failure.message);
      if (failure instanceof StudioRequestError && [409, 412].includes(failure.status)) {
        for (const queryKey of stale) void queryClient.invalidateQueries({ queryKey });
      }
    },
  });
}

interface ShellProps<T> {
  label?: string | undefined;
  inline?: boolean | undefined;
  title: string;
  open: boolean;
  setOpen: (open: boolean) => void;
  mutation: UseMutationResult<T, Error, void>;
  /** Everything the send needs is there. */
  ready: boolean;
  blocked: boolean;
  children: ReactNode;
}

/**
 * The send form, wherever it is shown: a popover over a template's page, or in place of the button
 * in a test run's step (`inline`). Only the shell differs; the form is the same one.
 */
export function SendShell<T>({ inline = false, ...props }: ShellProps<T>) {
  return inline ? <InlineShell {...props} /> : <PopoverShell {...props} />;
}

/** What a send asks for and says, and its Send button, with no notion of where it is shown. */
function SendForm<T>({
  size,
  title,
  mutation,
  ready,
  blocked,
  children,
  formRef,
  formProps,
  className,
  style,
  onCancel,
}: Pick<ShellProps<T>, 'title' | 'mutation' | 'ready' | 'blocked' | 'children'> & {
  size: 'sm' | 'xs';
  formRef?: Ref<HTMLFormElement>;
  formProps?: HTMLProps<HTMLFormElement>;
  className: string;
  style?: CSSProperties;
  /** Given, a Cancel button beside Send. */
  onCancel?: () => void;
}) {
  const { t } = useTranslation();
  const canSend = ready && !blocked && !mutation.isPending;
  const { error } = mutation;
  const send = (
    <Button
      type="submit"
      size={size}
      variant={onCancel === undefined ? 'default' : 'accent'}
      disabled={!canSend}
      className="gap-2"
    >
      {mutation.isPending ? (
        <LoaderCircle size={14} strokeWidth={2} className="animate-spin" aria-hidden />
      ) : (
        <Send size={size === 'xs' ? 12 : 14} strokeWidth={2} aria-hidden />
      )}
      {mutation.isPending ? t('emails.testSend.sending') : t('emails.testSend.send')}
    </Button>
  );
  return (
    <form
      ref={formRef}
      style={style}
      className={className}
      aria-label={title}
      {...formProps}
      onSubmit={(event) => {
        event.preventDefault();
        if (canSend) mutation.mutate();
      }}
    >
      {children}

      {blocked && (
        <p className="text-xs text-amber-700 dark:text-amber-400">{t('emails.testSend.blocked')}</p>
      )}
      {error !== null && (
        <div role="alert" className="text-xs wrap-anywhere text-red-600 dark:text-red-400">
          <p>{error.message}</p>
          {error instanceof StudioRequestError && error.issues !== undefined && (
            <ul className="mt-1 flex flex-col gap-0.5">
              {error.issues.map((issue, index) => (
                <li key={`${issue.path}:${index}`}>
                  {issue.path !== '' && <code className="mr-1.5 font-mono">{issue.path}</code>}
                  {issue.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {onCancel === undefined ? (
        send
      ) : (
        <div className="flex justify-end gap-2">
          <Button size={size} variant="outline" onClick={onCancel}>
            {t('emails.testSend.cancel')}
          </Button>
          {send}
        </div>
      )}
    </form>
  );
}

/** In a test run's step: the form takes the button's place, and Cancel or Escape gives it back. */
function InlineShell<T>({ label, open, setOpen, mutation, ...form }: ShellProps<T>) {
  const { t } = useTranslation();
  const ref = useRef<HTMLFormElement>(null);
  /* Opened, the whole form is brought into view; it grows as what it reads comes in. */
  useEffect(() => {
    const node = ref.current;
    if (!open || node === null) return;
    const reveal = () => node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(node);
    const done = setTimeout(() => observer.disconnect(), 1500);
    return () => {
      clearTimeout(done);
      observer.disconnect();
    };
  }, [open]);

  if (!open) {
    return (
      <Button
        size="xs"
        variant="outline"
        className="max-w-full min-w-0 gap-1.5"
        title={label}
        onClick={() => {
          /* A send still on its way stays one: reset, the button would send a second copy. */
          if (!mutation.isPending) mutation.reset();
          setOpen(true);
        }}
      >
        <Send size={12} strokeWidth={2} className="shrink-0" aria-hidden />
        <span className="min-w-0 truncate">{label ?? t('emails.testSend.button')}</span>
      </Button>
    );
  }
  return (
    <SendForm
      {...form}
      size="xs"
      mutation={mutation}
      formRef={ref}
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-3"
      style={superellipse}
      formProps={{
        onKeyDown: (event) => {
          if (event.key === 'Escape') setOpen(false);
        },
      }}
      onCancel={() => setOpen(false)}
    />
  );
}

/** Over a template's page: a popover from the button, closed by a press outside or Escape. */
function PopoverShell<T>({ label, open, setOpen, mutation, ...form }: ShellProps<T>) {
  const { t } = useTranslation();
  const { refs, floatingStyles, context } = useFloating({
    open,
    onOpenChange: (next) => {
      setOpen(next);
      /* A send still on its way stays one: reset, the button would send a second copy. */
      if (next && !mutation.isPending) mutation.reset();
    },
    placement: 'bottom-end',
    whileElementsMounted: autoUpdate,
    middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 })],
  });
  /* Taken out of `refs` here, as Menu does: they are callbacks, not refs read during render. */
  const {
    setFloating,
    setReference,
  }: {
    setFloating: (this: void, node: HTMLElement | null) => void;
    setReference: (this: void, node: ReferenceType | null) => void;
  } = refs;
  const { getReferenceProps, getFloatingProps } = useInteractions([
    useClick(context),
    useDismiss(context),
    useRole(context, { role: 'dialog' }),
  ]);

  return (
    <>
      <Button
        ref={setReference}
        size="sm"
        variant="outline"
        className="max-w-full min-w-0 gap-2"
        title={label}
        {...getReferenceProps()}
      >
        <Send size={14} strokeWidth={2} className="shrink-0" aria-hidden />
        <span className="min-w-0 truncate">{label ?? t('emails.testSend.button')}</span>
      </Button>
      {open && (
        <FloatingPortal>
          <FloatingFocusManager context={context} modal={false} initialFocus={-1}>
            <SendForm
              {...form}
              size="sm"
              mutation={mutation}
              formRef={setFloating}
              style={{ ...floatingStyles, ...superellipse }}
              className="z-50 flex w-96 max-w-[calc(100vw-16px)] flex-col gap-3 rounded-2xl border border-transparent bg-card p-4 shadow-lg ring-1 ring-edge outline-hidden"
              formProps={getFloatingProps()}
            />
          </FloatingFocusManager>
        </FloatingPortal>
      )}
    </>
  );
}
