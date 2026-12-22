import { useEffect, useMemo, useState } from 'react';
import type { SimulatorTraceEntry } from 'sendwend/testing';
import type { TestRunResult } from '../../server/test-run';
import { type LiveSend, liveSend } from './live-send';

/**
 * Walking a run that has already run: a step at a time, or played a beat a step to the end. With
 * "Send for real" on, each message the walk reaches is sent as it is shown, one after another,
 * and the walk waits for each send before it goes on.
 */

/** How long each step of a played walk stays before the next. */
const STEP_MS = 2000;

function prefersReducedMotion(): boolean {
  /* Not there outside a browser, as in tests. */
  const media = globalThis.matchMedia as typeof matchMedia | undefined;
  return media?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

export function useWalk({
  result,
  steps,
  shown,
  atEnd,
  enabled,
  who,
  show,
}: {
  result: TestRunResult | undefined;
  /** The trace indexes shown as steps. */
  steps: readonly number[];
  /** How many of them are shown. */
  shown: number;
  atEnd: boolean;
  /** The panel is open: closed, playing stops. */
  enabled: boolean;
  /** Who the run was found for, for messages with no recipient of their own. */
  who: string | undefined;
  /** Show the first `count` steps. */
  show: (count: number) => void;
}) {
  const [playing, setPlaying] = useState(false);
  const [live, setLive] = useState(false);
  /* What became of each message sent for real, by trace index. */
  const [sends, setSends] = useState<Record<number, LiveSend>>({});
  const [sending, setSending] = useState(false);

  /** Show up to `count` steps, sending for real each message among them when `live` is on. */
  const advance = (count: number) => {
    const from = shown;
    const to = Math.min(count, steps.length);
    show(to);
    if (!live || result === undefined) return;
    const messages = steps.slice(from, to).flatMap((index) => {
      const entry = result.trace[index] as SimulatorTraceEntry | undefined;
      return entry?.kind === 'message' ? [{ index, message: entry.message }] : [];
    });
    if (messages.length === 0) return;
    setSending(true);
    void (async () => {
      try {
        for (const { index, message } of messages) {
          setSends((all) => ({ ...all, [index]: { state: 'sending' } }));
          const outcome = await liveSend(message, who);
          setSends((all) => ({ ...all, [index]: outcome }));
        }
      } finally {
        setSending(false);
      }
    })();
  };

  /* One step per beat while playing; a send in flight holds the next step until it is answered. */
  useEffect(() => {
    if (!playing) return;
    if (atEnd || !enabled) {
      setPlaying(false);
      return;
    }
    if (sending) return;
    const timer = setTimeout(() => advance(shown + 1), STEP_MS);
    return () => clearTimeout(timer);
    // Each beat is scheduled from the render that shows the step before it
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, shown, sending, atEnd, enabled]);

  /* Where the run's email goes, as the send will take it: its own recipient, else who was found. */
  const liveTo = useMemo(() => {
    for (const entry of result?.trace ?? []) {
      if (
        entry.kind === 'message' &&
        entry.message.channel === 'email' &&
        entry.message.recipient !== undefined
      )
        return entry.message.recipient;
    }
    return who;
  }, [result, who]);

  return {
    /** A new run: playback stops; what was sent stays sent, and is never sent again by itself. */
    stop: () => {
      setPlaying(false);
      setSends({});
    },
    /** Someone else is tested: sending for real is off until asked for again. */
    reset: () => {
      setPlaying(false);
      setLive(false);
    },
    controls: {
      playing,
      live,
      sends,
      sending,
      liveTo,
      next: () => {
        if (!sending) advance(shown + 1);
      },
      play: () => {
        /* Without motion, and with nothing to send, the end is shown at once. */
        if (!live && prefersReducedMotion()) advance(steps.length);
        else setPlaying(true);
      },
      pause: () => setPlaying(false),
      /** Straight to the end, sending nothing more. */
      skip: () => {
        setPlaying(false);
        show(steps.length);
      },
      setLive: (on: boolean) => {
        if (!on) setPlaying(false);
        setLive(on);
      },
    },
  };
}
