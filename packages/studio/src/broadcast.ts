import { type BroadcastRunStatus, JourneyClient } from 'sendwend/client';

/**
 * `sendwend broadcast <launch|status|cancel> <id>`: a broadcast (`broadcast()`) driven from the
 * terminal, through the host's `/broadcasts` routes. A launch needs `--confirm <n>`, the audience
 * its Studio page shows, so nobody launches one blind; without it the command prints the count
 * now and launches nothing.
 */

export interface BroadcastCommand {
  action: string | undefined;
  id: string | undefined;
  confirm?: string | undefined;
  at?: string | undefined;
  /** The host's origin (`--origin`, else $WORKFLOW_ORIGIN). */
  origin: string | undefined;
  /** The host's bearer ($API_TOKEN). */
  token?: string | undefined;
  fetch?: typeof fetch;
}

export const BROADCAST_USAGE = [
  'sendwend broadcast launch <id> --confirm <audience> [--at <ISO time>]',
  'sendwend broadcast status <id>',
  'sendwend broadcast cancel <id>',
  '(the host is --origin <url> or $WORKFLOW_ORIGIN; the bearer is $API_TOKEN)',
];

function runLine(run: BroadcastRunStatus): string {
  return `${run.at}  ${run.status.padEnd(9)}  ${run.entered} entered`;
}

/** What to print, and whether it failed. */
export async function runBroadcast(
  command: BroadcastCommand
): Promise<{ lines: string[]; failed: boolean }> {
  const fail = (...lines: string[]) => ({ lines, failed: true });
  const { action, id, origin } = command;
  if (id === undefined || id === '' || action === undefined) {
    return fail('broadcast needs an action and a broadcast id:', ...BROADCAST_USAGE);
  }
  if (origin === undefined || origin === '') {
    return fail('broadcast needs the host: --origin <url> or WORKFLOW_ORIGIN');
  }
  const client = new JourneyClient({
    origin,
    ...(command.token === undefined ? {} : { token: command.token }),
    ...(command.fetch === undefined ? {} : { fetch: command.fetch }),
  });
  const refused = (error: { code: string; message: string }) =>
    fail(`${id}: ${error.message} (${error.code})`);

  if (action === 'launch') {
    if (command.confirm === undefined) {
      // Nothing is sent without the count confirmed: say what it is now
      const { data, error } = await client.broadcasts.preview(id);
      if (error !== undefined) return refused(error);
      const at = command.at === undefined ? '' : ` --at ${command.at}`;
      return fail(
        `${id} would reach ${data.audience} people now; nothing was launched.`,
        `Launch it with: sendwend broadcast launch ${id} --confirm ${data.audience}${at}`
      );
    }
    const confirm = Number(command.confirm);
    if (!Number.isInteger(confirm) || confirm < 0) {
      return fail('--confirm must be the audience to launch to (a whole number)');
    }
    const { data, error } = await client.broadcasts.launch(id, {
      confirm,
      ...(command.at === undefined ? {} : { at: command.at }),
    });
    if (error !== undefined) return refused(error);
    return {
      lines: [`${id}: launched for ${data.audience} people.`, runLine(data.run)],
      failed: false,
    };
  }
  if (action === 'status') {
    const { data, error } = await client.broadcasts.get(id);
    if (error !== undefined) return refused(error);
    return {
      lines: data.runs.length === 0 ? [`${id} was never launched.`] : data.runs.map(runLine),
      failed: false,
    };
  }
  if (action === 'cancel') {
    const { data, error } = await client.broadcasts.cancel(id);
    if (error !== undefined) return refused(error);
    return { lines: [`${id}: canceled.`, runLine(data.run)], failed: false };
  }
  return fail(`unknown broadcast action "${action}":`, ...BROADCAST_USAGE);
}
